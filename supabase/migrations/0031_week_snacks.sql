-- Snacks as a family list (28 Nov 2026): the week's snacks are a list of what's made (or bought) on which day and how
-- many batches, for anyone to have. Replaces each person's snacks (snack_eats, now left as it is and no longer used).
-- Meal partners (overnight oats → boiled eggs) are unchanged. See docs/superpowers/specs/2026-11-28-snack-list-design.md.

create table public.week_snacks (
  id uuid primary key default gen_random_uuid(),
  plan_week_id uuid not null references public.plan_weeks (id) on delete cascade,
  recipe_id uuid not null references public.recipes (id) on delete cascade,
  make_date date not null,
  batches numeric(3, 1) not null default 1 check (batches > 0 and batches <= 6),
  added_by text not null default 'household' check (added_by in ('claude', 'household')),
  unique (plan_week_id, recipe_id, make_date)
);
create index week_snacks_week on public.week_snacks (plan_week_id);
alter table public.week_snacks enable row level security;
create policy "household access" on public.week_snacks
  for all to authenticated
  using (exists (select 1 from public.plan_weeks w where w.id = plan_week_id and public.is_member(w.household_id)))
  with check (
    exists (select 1 from public.plan_weeks w where w.id = plan_week_id and public.is_member(w.household_id))
    and exists (select 1 from public.plan_weeks w join public.recipes x on x.household_id = w.household_id where w.id = plan_week_id and x.id = recipe_id)
  );
grant select, insert, update, delete on public.week_snacks to authenticated, service_role;

-- Each week's snacks so far, one row per recipe and make day.
insert into public.week_snacks (plan_week_id, recipe_id, make_date, batches, added_by)
  select plan_week_id, recipe_id, make_date, 1, case when bool_or(added_by = 'household') then 'household' else 'claude' end
  from public.snack_eats group by plan_week_id, recipe_id, make_date
  on conflict do nothing;

-- Claude's week now comes with its snack list (p_snacks: [{recipe_id, make_date, batches}]) in place of each person's
-- snacks. A replan replaces Claude's snacks and keeps the household's.
drop function public.save_claude_week(uuid, int, jsonb, text, jsonb, jsonb, int[], jsonb, jsonb);
create function public.save_claude_week(p_request uuid, p_days int, p_slots jsonb, p_summary text, p_cooking jsonb default null,
  p_office jsonb default null, p_prep int[] default null, p_snacks jsonb default null, p_partners jsonb default null) returns uuid
language plpgsql set search_path = public as $$
declare
  r public.week_plan_requests;
  w public.plan_weeks;
begin
  select * into r from public.week_plan_requests where id = p_request for update;
  if r.id is null or r.status <> 'planning' then raise exception 'not_planning'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_slots) as s(recipe_id uuid)
    where s.recipe_id is not null
      and not exists (select 1 from public.recipes x where x.id = s.recipe_id and x.household_id = r.household_id)
  ) or exists (
    select 1 from jsonb_to_recordset(coalesce(p_snacks, '[]')) as e(recipe_id uuid)
    where not exists (select 1 from public.recipes x where x.id = e.recipe_id and x.household_id = r.household_id)
  ) then raise exception 'unknown_recipe'; end if;

  select * into w from public.plan_weeks where household_id = r.household_id and week_start = r.week_start for update;
  if w.id is not null and w.status = 'approved' then raise exception 'week_approved'; end if;
  if w.id is not null and not r.replace then raise exception 'week_exists'; end if;
  if w.id is null then
    insert into public.plan_weeks (household_id, week_start, days, planned_by, summary, cooking_minutes, office_days, prep_days, new_partners)
      values (r.household_id, r.week_start, p_days, 'claude', p_summary, p_cooking, p_office, p_prep, p_partners) returning * into w;
  else
    delete from public.meal_slots where plan_week_id = w.id;
    -- The household's own snacks stay; Claude's go with the old plan.
    delete from public.week_snacks where plan_week_id = w.id and added_by <> 'household';
    delete from public.shopping_ticks where plan_week_id = w.id;
    update public.plan_weeks set days = p_days, planned_by = 'claude', summary = p_summary, cooking_minutes = p_cooking,
      office_days = p_office, prep_days = p_prep, new_partners = p_partners, proposed_at = now() where id = w.id;
  end if;

  insert into public.meal_slots (plan_week_id, date, slot, recipe_id, mode, portions, guests, locked, reason, source_date, batch)
    select w.id, s.date, s.slot, s.recipe_id, s.mode, s.portions, coalesce(s.guests, 0), coalesce(s.locked, false), s.reason, s.source_date, s.batch
    from jsonb_to_recordset(p_slots) as s(date date, slot text, recipe_id uuid, mode text, portions numeric, guests int,
      locked boolean, reason text, source_date date, batch text);
  -- A snack the household already has on that day wins over Claude's.
  insert into public.week_snacks (plan_week_id, recipe_id, make_date, batches, added_by)
    select w.id, e.recipe_id, e.make_date, coalesce(e.batches, 1), 'claude'
    from jsonb_to_recordset(coalesce(p_snacks, '[]')) as e(recipe_id uuid, make_date date, batches numeric)
    on conflict (plan_week_id, recipe_id, make_date) do nothing;

  update public.week_plan_requests set status = 'done', summary = p_summary, finished_at = now() where id = p_request;
  return w.id;
end $$;
-- Only the service key (the connector and the Mac) saves Claude's weeks.
revoke execute on function public.save_claude_week(uuid, int, jsonb, text, jsonb, jsonb, int[], jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_claude_week(uuid, int, jsonb, text, jsonb, jsonb, int[], jsonb, jsonb) to service_role;
