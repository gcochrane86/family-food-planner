-- "Send to Cookidoo" on a recipe: one recipe made as a Created Recipe at the portions shown, outside any week (no My
-- Week entry). The watcher on the owner's Mac starts Claude for it, as it does for a week's sync.
create table public.cookidoo_sends (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  recipe_id uuid not null references public.recipes (id) on delete cascade,
  portions integer not null check (portions between 1 and 40),
  status text not null default 'requested' check (status in ('requested', 'filling', 'done', 'failed')),
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  summary text check (char_length(summary) <= 500)
);
-- One send waiting per recipe: tapping again while it's waiting asks for nothing more.
create unique index cookidoo_sends_waiting on public.cookidoo_sends (recipe_id) where status in ('requested', 'filling');
create index cookidoo_sends_recipe on public.cookidoo_sends (recipe_id, requested_at desc);

alter table public.cookidoo_sends enable row level security;
create policy "household access" on public.cookidoo_sends
  for all to authenticated
  using (public.is_member(household_id))
  with check (public.is_member(household_id)
    and exists (select 1 from public.recipes r where r.id = recipe_id and r.household_id = cookidoo_sends.household_id));
