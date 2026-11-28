// @vitest-environment node
// Runs the Supabase migrations in an in-memory Postgres with a stand-in auth schema, then checks the access rules.
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const OWNER = '11111111-1111-1111-1111-111111111111';
const PARTNER = '22222222-2222-2222-2222-222222222222';
const STRANGER = '33333333-3333-3333-3333-333333333333';
let db;

async function as(uid, sql) {
  await db.exec(`reset role; select set_config('request.uid', '${uid}', false); set role authenticated;`);
  return (await db.query(sql)).rows;
}
const one = async (uid, sql) => Object.values((await as(uid, sql))[0])[0];
const fails = async (uid, sql) => as(uid, sql).then(() => null, (e) => e.message);

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    -- Stand-in for Supabase Storage's tables (RLS is on there by default).
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean default false);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid);
    create function storage.foldername(name text) returns text[] language sql immutable
      as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant all on storage.objects, storage.buckets to anon, authenticated;
    grant execute on function storage.foldername(text) to anon, authenticated;`);
  // 0004_schedule needs Supabase's pg_cron/pg_net/Vault, which the in-memory Postgres doesn't have; it holds no tables or rules.
  for (const f of readdirSync('supabase/migrations').sort().filter((f) => !f.includes('_schedule'))) {
    await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
  }
  // Supabase grants table privileges to these roles by default; RLS is what limits rows.
  await db.exec(`grant all on all tables in schema public to anon, authenticated;
    insert into auth.users values ('${OWNER}'), ('${PARTNER}'), ('${STRANGER}');`);
});

test('a stranger sees and changes nothing in another household', async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  await as(OWNER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'You', 'adult', 1.25)`);
  expect(await as(STRANGER, 'select * from members')).toHaveLength(0);
  expect(await as(STRANGER, 'select * from households')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'X', 'adult', 1)`))
    .toMatch(/row-level security/);
});

test('signed-out callers cannot create a household', async () => {
  expect(await fails('', `select create_household('x')`)).toMatch(/not_signed_in/);
});

test('invite codes are 10 characters from an unambiguous alphabet', async () => {
  await one(OWNER, `select create_household('Home')`);
  const code = await one(OWNER, 'select invite_code from households');
  expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{10}$/);
});

test('the partner joins with the code, in any case', async () => {
  await one(OWNER, `select create_household('Home')`);
  const code = await one(OWNER, 'select invite_code from households');
  await one(PARTNER, `select join_household('${code.toLowerCase()}')`);
  expect(await as(PARTNER, 'select * from households')).toHaveLength(1);
});

test('a wrong code returns null, and the sixth wrong code in an hour is refused', async () => {
  await one(OWNER, `select create_household('Home')`);
  for (let i = 0; i < 5; i++) expect(await one(STRANGER, `select join_household('WRONGCODE${i}')`)).toBeNull();
  const code = await one(OWNER, 'select invite_code from households');
  expect(await fails(STRANGER, `select join_household('${code}')`)).toMatch(/too_many_attempts/);
});

test('creating a second household is refused', async () => {
  await one(OWNER, `select create_household('Home')`);
  expect(await fails(OWNER, `select create_household('Again')`)).toMatch(/already_member/);
});

test('joining another household leaves the old one, deleting it when nobody else is in it', async () => {
  await one(OWNER, `select create_household('Home')`);
  const code = await one(OWNER, 'select invite_code from households');
  const mistake = await one(PARTNER, `select create_household('Oops')`);
  await one(PARTNER, `select join_household('${code}')`);
  expect(await as(PARTNER, 'select household_id from household_users')).toHaveLength(1);
  await db.exec('reset role');
  expect((await db.query(`select * from households where id = '${mistake}'`)).rows).toHaveLength(0);
});

test('a staple can only be tracked once per ingredient', async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  const ing = await one(OWNER, `insert into ingredients (household_id, name, is_staple) values ('${hid}', 'Olive oil', true) returning id`);
  await as(OWNER, `insert into pantry_items (household_id, ingredient_id, staple_status) values ('${hid}', '${ing}', 'have')`);
  expect(await fails(OWNER, `insert into pantry_items (household_id, ingredient_id, staple_status) values ('${hid}', '${ing}', 'have')`))
    .toMatch(/duplicate key/);
});

test('portion weights outside 0.1–3 are rejected', async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  expect(await fails(OWNER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'Big', 'adult', 5)`))
    .toMatch(/check constraint/);
});

// Phase 2: recipes and images ------------------------------------------------

async function recipeFor(uid, slug = 'honey-chilli') {
  const hid = await one(uid, `select create_household('Home')`);
  const rid = await one(uid, `insert into recipes (household_id, slug, title, kind, source, base_portions)
    values ('${hid}', '${slug}', 'Honey chilli chicken', 'meal', 'own_doc', 6) returning id`);
  return { hid, rid };
}

test("a stranger cannot read another household's recipes, ingredients or steps", async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_ingredients (recipe_id, position, name, qty, unit) values ('${rid}', 1, 'chicken', 1200, 'g')`);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body) values ('${rid}', 'finish', 1, 'Rice on', 'Rinse the rice')`);
  expect(await as(OWNER, 'select * from recipe_steps')).toHaveLength(1);
  for (const t of ['recipes', 'recipe_ingredients', 'recipe_steps']) expect(await as(STRANGER, `select * from ${t}`)).toHaveLength(0);
  expect(await fails(STRANGER, `insert into recipe_steps (recipe_id, phase, position, title, body) values ('${rid}', 'finish', 2, 'x', 'x')`))
    .toMatch(/row-level security/);
});

test('a slug is unique within a household', async () => {
  const { hid } = await recipeFor(OWNER);
  expect(await fails(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions)
    values ('${hid}', 'honey-chilli', 'Again', 'meal', 'own_doc', 6)`)).toMatch(/duplicate key/);
});

test('deleting a recipe removes its ingredients and steps', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_ingredients (recipe_id, position, name) values ('${rid}', 1, 'rice')`);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body) values ('${rid}', 'prep_8pm', 1, 't', 'b')`);
  await as(OWNER, `delete from recipes where id = '${rid}'`);
  expect(await as(OWNER, 'select * from recipe_ingredients')).toHaveLength(0);
  expect(await as(OWNER, 'select * from recipe_steps')).toHaveLength(0);
});

test('a bad step phase or machine is rejected', async () => {
  const { rid } = await recipeFor(OWNER);
  expect(await fails(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body) values ('${rid}', 'lunch', 1, 't', 'b')`))
    .toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, machine) values ('${rid}', 'finish', 1, 't', 'b', 'toaster')`))
    .toMatch(/check constraint/);
});

test('images can only be saved into your own household folder', async () => {
  const { hid } = await recipeFor(OWNER);
  await as(OWNER, `insert into storage.objects (bucket_id, name) values ('recipe-images', '${hid}/hero/x.jpg')`);
  expect(await fails(STRANGER, `insert into storage.objects (bucket_id, name) values ('recipe-images', '${hid}/hero/y.jpg')`))
    .toMatch(/row-level security/);
  await db.exec('reset role');
  expect((await db.query(`select public from storage.buckets where id = 'recipe-images'`)).rows[0].public).toBe(true);
});

test('replacing a recipe keeps step photos and is all-or-nothing', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_ingredients (recipe_id, position, name) values ('${rid}', 1, 'old rice')`);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, image_path)
    values ('${rid}', 'finish', 1, 'Rice on', 'old', 'h/steps/s-1.jpg')`);
  const ingredients = JSON.stringify([{ position: 1, name: 'basmati rice', qty: 400, unit: 'g' }]);
  const steps = JSON.stringify([{ phase: 'finish', position: 1, title: 'Rice on', body: 'new', at_minute: 0, timer_minutes: 20 }]);
  expect(await one(OWNER, `select replace_recipe_contents('${rid}', '${ingredients}', '${steps}')`)).toBe(1);
  expect(await as(OWNER, 'select name from recipe_ingredients')).toEqual([{ name: 'basmati rice' }]);
  expect(await as(OWNER, 'select body, image_path from recipe_steps')).toEqual([{ body: 'new', image_path: 'h/steps/s-1.jpg' }]);

  const bad = JSON.stringify([{ phase: 'lunch', position: 1, title: 'x', body: 'x' }]);
  expect(await fails(OWNER, `select replace_recipe_contents('${rid}', '[]', '${bad}')`)).toMatch(/check constraint/);
  expect(await as(OWNER, 'select name from recipe_ingredients')).toEqual([{ name: 'basmati rice' }]);
  expect(await as(OWNER, 'select body from recipe_steps')).toEqual([{ body: 'new' }]);
});

test("a stranger cannot replace another household's recipe", async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_ingredients (recipe_id, position, name) values ('${rid}', 1, 'rice')`);
  await as(STRANGER, `select replace_recipe_contents('${rid}', '[]', '[]')`).catch(() => {});
  expect(await as(OWNER, 'select name from recipe_ingredients')).toEqual([{ name: 'rice' }]);
});

// Phase 3: plans ---------------------------------------------------------------

async function weekFor(uid) {
  const { hid, rid } = await recipeFor(uid);
  const wid = await one(uid, `insert into plan_weeks (household_id, week_start, days) values ('${hid}', '2026-10-19', 7) returning id`);
  await as(uid, `insert into meal_slots (plan_week_id, date, slot, recipe_id, mode, portions, reason)
    values ('${wid}', '2026-10-19', 'dinner', '${rid}', 'cook', 6, 'Chicken night')`);
  await as(uid, `insert into shopping_ticks (plan_week_id, delivery, item_key, ticked) values ('${wid}', 'sun', 'onion|', true)`);
  return { hid, rid, wid };
}

test("a stranger cannot see or change another household's plans", async () => {
  const { wid } = await weekFor(OWNER);
  for (const t of ['plan_weeks', 'meal_slots', 'shopping_ticks']) expect(await as(STRANGER, `select * from ${t}`)).toHaveLength(0);
  expect(await fails(STRANGER, `insert into meal_slots (plan_week_id, date, slot, mode) values ('${wid}', '2026-10-20', 'dinner', 'out')`))
    .toMatch(/row-level security/);
});

test('one plan per household per week', async () => {
  const { hid } = await weekFor(OWNER);
  expect(await fails(OWNER, `insert into plan_weeks (household_id, week_start, days) values ('${hid}', '2026-10-19', 5)`)).toMatch(/duplicate key/);
});

test('approving a week twice is harmless', async () => {
  const { wid } = await weekFor(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  const first = await one(OWNER, `select approved_at from plan_weeks where id = '${wid}'`);
  await as(OWNER, `select approve_week('${wid}')`);
  expect(await one(OWNER, `select status from plan_weeks where id = '${wid}'`)).toBe('approved');
  expect(await one(OWNER, `select approved_at from plan_weeks where id = '${wid}'`)).toEqual(first);
});

test("a stranger cannot approve someone else's week", async () => {
  const { wid } = await weekFor(OWNER);
  await as(STRANGER, `select approve_week('${wid}')`).catch(() => {});
  expect(await one(OWNER, `select status from plan_weeks where id = '${wid}'`)).toBe('draft');
});

test('deleting a week removes its slots and ticks', async () => {
  const { wid } = await weekFor(OWNER);
  await as(OWNER, `delete from plan_weeks where id = '${wid}'`);
  expect(await as(OWNER, 'select * from meal_slots')).toHaveLength(0);
  expect(await as(OWNER, 'select * from shopping_ticks')).toHaveLength(0);
});

test('recipe protein only accepts the known kinds', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `update recipes set protein = 'fish' where id = '${rid}'`);
  expect(await fails(OWNER, `update recipes set protein = 'tofu' where id = '${rid}'`)).toMatch(/check constraint/);
});

// Phase 4: basics, Spar list, products, basket runs ------------------------------

test("a stranger cannot see or change another household's basics, Spar list, products or basket runs", async () => {
  const { hid, wid } = await weekFor(OWNER);
  await as(OWNER, `insert into weekly_basics (household_id, position, name, qty, unit, delivery) values ('${hid}', 1, 'Eggs', 18, '', 'sun')`);
  await as(OWNER, `insert into quick_shop_items (household_id, name) values ('${hid}', 'Coriander')`);
  await as(OWNER, `insert into products (household_id, item_key, product_name, pack_size, pack_unit) values ('${hid}', 'egg|', 'Free range eggs x12', 12, '')`);
  await as(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'sun')`);
  for (const t of ['weekly_basics', 'quick_shop_items', 'products', 'basket_runs']) {
    expect(await as(OWNER, `select * from ${t}`)).toHaveLength(1);
    expect(await as(STRANGER, `select * from ${t}`)).toHaveLength(0);
  }
  expect(await fails(STRANGER, `insert into quick_shop_items (household_id, name) values ('${hid}', 'x')`)).toMatch(/row-level security/);
  expect(await fails(STRANGER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'tue')`)).toMatch(/row-level security/);
});

test('one basket run per delivery per week', async () => {
  const { wid } = await weekFor(OWNER);
  await as(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'sun')`);
  expect(await fails(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'sun')`)).toMatch(/duplicate key/);
});

test('a Spar item needs a name of 1 to 80 characters', async () => {
  const { hid } = await recipeFor(OWNER);
  expect(await fails(OWNER, `insert into quick_shop_items (household_id, name) values ('${hid}', '  ')`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into quick_shop_items (household_id, name) values ('${hid}', '${'x'.repeat(81)}')`)).toMatch(/check constraint/);
});

test('0006 adds rating and image_source with their checks', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `update recipes set rating = 'up' where id = '${rid}'`);
  expect(await fails(OWNER, `update recipes set rating = 'meh' where id = '${rid}'`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, image_path, image_source)
    values ('${rid}', 'finish', 1, 'x', 'x', 'p.jpg', 'ai')`)).toMatch(/check constraint/);
});

test('replace_recipe_contents keeps a generated photo and its source', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, image_path, image_source)
    values ('${rid}', 'finish', 1, 'Simmer', 'old', 'x.jpg', 'generated')`);
  const steps = JSON.stringify([{ phase: 'finish', position: 1, title: 'Simmer', body: 'new' }]);
  await one(OWNER, `select replace_recipe_contents('${rid}', '[]', '${steps}')`);
  expect(await as(OWNER, 'select image_path, image_source from recipe_steps')).toEqual([{ image_path: 'x.jpg', image_source: 'generated' }]);
});

test('0007 lets a basket run be marked filling, with when it started', async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-10-19') returning id`);
  const rid = await one(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'sun') returning id`);
  await as(OWNER, `update basket_runs set status = 'filling', started_at = now() where id = '${rid}'`);
  expect(await one(OWNER, `select status from basket_runs where id = '${rid}'`)).toBe('filling');
  expect(await fails(OWNER, `update basket_runs set status = 'busy' where id = '${rid}'`)).toMatch(/check constraint/);
});

async function cookidooWeek(uid) {
  const { hid, rid } = await recipeFor(uid);
  // This week's Monday, so "recent weeks" rules keep working whatever day the tests run.
  const monday = `date_trunc('week', current_date)::date`;
  const wid = await one(uid, `insert into plan_weeks (household_id, week_start) values ('${hid}', ${monday}) returning id`);
  await as(uid, `insert into meal_slots (plan_week_id, date, slot, mode, recipe_id, portions) values
    ('${wid}', ${monday}, 'dinner', 'cook', '${rid}', 3), ('${wid}', ${monday}, 'breakfast', 'routine', null, null)`);
  return { hid, rid, wid };
}
const runs = (uid, wid) => as(uid, `select status from cookidoo_runs where plan_week_id = '${wid}'`);

test('approving a week asks for a Cookidoo sync, once', async () => {
  const { wid } = await cookidooWeek(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `select approve_week('${wid}')`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'requested' }]);
});

test("changing an approved week's dinner asks for a sync again", async () => {
  const { hid, wid } = await cookidooWeek(OWNER);
  const other = await one(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions) values ('${hid}', 'curry', 'Curry', 'meal', 'claude', 6) returning id`);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `update cookidoo_runs set status = 'done' where plan_week_id = '${wid}'`);
  await as(OWNER, `update meal_slots set routine_choice = 'Baked oats' where slot = 'breakfast'`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'done' }]);
  await as(OWNER, `update meal_slots set recipe_id = '${other}' where slot = 'dinner'`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'requested' }]);
});

test('a dinner change in a draft week does not ask for a sync', async () => {
  const { wid } = await cookidooWeek(OWNER);
  await as(OWNER, `update meal_slots set portions = 6 where slot = 'dinner'`);
  expect(await runs(OWNER, wid)).toEqual([]);
});

test('editing a sent recipe marks it outdated', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `update recipes set cookidoo_status = 'sent', cookidoo_url = 'https://cookidoo.co.uk/created-recipes/en-GB/x' where id = '${rid}'`);
  await one(OWNER, `select replace_recipe_contents('${rid}', '[]', '${JSON.stringify([{ phase: 'finish', position: 1, title: 'x', body: 'y' }])}')`);
  expect(await one(OWNER, `select cookidoo_status from recipes where id = '${rid}'`)).toBe('outdated');
});

test("a stranger can't see another household's Cookidoo runs", async () => {
  const { wid } = await cookidooWeek(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  expect(await as(STRANGER, 'select * from cookidoo_runs')).toHaveLength(0);
});

test('a dinner change while a sync is under way is kept for afterwards', async () => {
  const { hid, wid } = await cookidooWeek(OWNER);
  const other = await one(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions) values ('${hid}', 'curry', 'Curry', 'meal', 'claude', 6) returning id`);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `update cookidoo_runs set status = 'filling', requested_at = now() - interval '10 minutes', started_at = now() - interval '1 minute' where plan_week_id = '${wid}'`);
  await as(OWNER, `update meal_slots set recipe_id = '${other}' where slot = 'dinner'`);
  expect(await as(OWNER, `select status, requested_at > started_at as changed from cookidoo_runs where plan_week_id = '${wid}'`))
    .toEqual([{ status: 'filling', changed: true }]);
});

test("the app's upsert of a changed dinner asks for a sync", async () => {
  const { wid, rid } = await cookidooWeek(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `update cookidoo_runs set status = 'done' where plan_week_id = '${wid}'`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, recipe_id, portions) values ('${wid}', date_trunc('week', current_date)::date, 'dinner', 'cook', '${rid}', 6)
    on conflict (plan_week_id, date, slot) do update set portions = excluded.portions`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'requested' }]);
});

test("recording Claude's My Week entry does not ask for another sync", async () => {
  const { wid, rid } = await cookidooWeek(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `update cookidoo_runs set status = 'done' where plan_week_id = '${wid}'`);
  await as(OWNER, `update meal_slots set cookidoo_recipe_id = '${rid}' where slot = 'dinner'`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'done' }]);
});

test('editing a recipe that is in an approved week asks for a sync', async () => {
  const { wid, rid } = await cookidooWeek(OWNER);
  await as(OWNER, `select approve_week('${wid}')`);
  await as(OWNER, `update cookidoo_runs set status = 'done' where plan_week_id = '${wid}'`);
  await as(OWNER, `update recipes set cookidoo_status = 'sent' where id = '${rid}'`);
  await one(OWNER, `select replace_recipe_contents('${rid}', '[]', '${JSON.stringify([{ phase: 'finish', position: 1, title: 'x', body: 'y' }])}')`);
  expect(await runs(OWNER, wid)).toEqual([{ status: 'requested' }]);
});

test("a stranger can't request a sync for another household's week", async () => {
  const { wid } = await cookidooWeek(OWNER);
  await as(STRANGER, `select request_cookidoo_sync('${wid}')`).catch(() => {});
  expect(await runs(OWNER, wid)).toEqual([]);
});

test('a step keeps its photo description when the recipe is re-seeded', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, image_path, image_source, photo_hint)
    values ('${rid}', 'finish', 1, 'Simmer', 'old', 'x.jpg', 'generated', 'Chickpeas bubbling in sauce')`);
  await one(OWNER, `select replace_recipe_contents('${rid}', '[]', '${JSON.stringify([{ phase: 'finish', position: 1, title: 'Simmer', body: 'new' }])}')`);
  expect(await as(OWNER, 'select photo_hint from recipe_steps')).toEqual([{ photo_hint: 'Chickpeas bubbling in sauce' }]);
});

test('0009: a basket run can ask for the trolley to be emptied first', async () => {
  const { wid } = await weekFor(OWNER);
  const rid = await one(OWNER, `insert into basket_runs (plan_week_id, delivery, empty_first) values ('${wid}', 'sun', true) returning id`);
  expect(await one(OWNER, `select empty_first from basket_runs where id = '${rid}'`)).toBe(true);
  const plain = await one(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'tue') returning id`);
  expect(await one(OWNER, `select empty_first from basket_runs where id = '${plain}'`)).toBe(false);
});

test('0028: a basket run keeps how far the fill has got', async () => {
  const { wid } = await weekFor(OWNER);
  const rid = await one(OWNER, `insert into basket_runs (plan_week_id, delivery) values ('${wid}', 'sun') returning id`);
  expect(await one(OWNER, `select progress from basket_runs where id = '${rid}'`)).toBe(null);
  await as(OWNER, `update basket_runs set progress = '{"stage":"adding","done":3,"total":10}' where id = '${rid}'`);
  expect(await one(OWNER, `select progress->>'done' from basket_runs where id = '${rid}'`)).toBe('3');
});

test('0029: what is already in Cookidoo becomes each recipe\'s first copy, and My Week remembers its size', async () => {
  const { rid, wid } = await weekFor(OWNER);
  await as(OWNER, `update recipes set cookidoo_url = 'https://cookidoo.co.uk/c', cookidoo_portions = 3.5, cookidoo_hash = 'abc' where id = '${rid}'`);
  await as(OWNER, `update meal_slots set cookidoo_recipe_id = '${rid}' where plan_week_id = '${wid}'`);
  const sql = readFileSync('supabase/migrations/0029_cookidoo_copies.sql', 'utf8').split('\n').filter((l) => !l.startsWith('--') && !l.startsWith('alter table')).join('\n');
  for (const stmt of sql.split(';').map((x) => x.trim()).filter(Boolean)) await as(OWNER, stmt);
  expect(await one(OWNER, `select cookidoo_copies from recipes where id = '${rid}'`)).toEqual({ 4: { url: 'https://cookidoo.co.uk/c', hash: 'abc' } });
  expect(await one(OWNER, `select cookidoo_portions from meal_slots where plan_week_id = '${wid}'`)).toBe(4);
});

test("0033: sending one recipe to Cookidoo: the household's own recipe, one waiting at a time", async () => {
  const { hid, rid } = await recipeFor(OWNER);
  const sid = await one(OWNER, `insert into cookidoo_sends (household_id, recipe_id, portions) values ('${hid}', '${rid}', 4) returning id`);
  expect(await one(OWNER, `select status from cookidoo_sends where id = '${sid}'`)).toBe('requested');
  expect(await fails(OWNER, `insert into cookidoo_sends (household_id, recipe_id, portions) values ('${hid}', '${rid}', 6)`)).toMatch(/duplicate key/);
  await as(OWNER, `update cookidoo_sends set status = 'done' where id = '${sid}'`);
  await as(OWNER, `insert into cookidoo_sends (household_id, recipe_id, portions) values ('${hid}', '${rid}', 6)`);
  expect(await fails(OWNER, `insert into cookidoo_sends (household_id, recipe_id, portions, status) values ('${hid}', '${rid}', 0, 'done')`)).toMatch(/check constraint/);
  expect(await as(STRANGER, 'select * from cookidoo_sends')).toHaveLength(0);
  const theirs = (await recipeFor(PARTNER)).rid;
  expect(await fails(OWNER, `insert into cookidoo_sends (household_id, recipe_id, portions) values ('${hid}', '${theirs}', 4)`)).toMatch(/row-level security/);
  expect(await fails(STRANGER, `insert into cookidoo_sends (household_id, recipe_id, portions) values ('${hid}', '${rid}', 4)`)).toMatch(/row-level security/);
});

test("0032: an ad-hoc meal can carry tonight's version, and only its household sees it", async () => {
  const { hid, rid } = await recipeFor(OWNER);
  const mid = await one(OWNER, `insert into adhoc_meals (household_id, recipe_id, meal, portions) values ('${hid}', '${rid}', 'dinner', 4) returning id`);
  expect(await one(OWNER, `select version from adhoc_meals where id = '${mid}'`)).toBeNull();
  await as(OWNER, `update adhoc_meals set version = '{"based_on":"${rid}","note":"Yoghurt","ingredients":[],"steps":[]}' where id = '${mid}'`);
  expect(await one(OWNER, `select version->>'note' from adhoc_meals where id = '${mid}'`)).toBe('Yoghurt');
  expect(await as(STRANGER, `select version from adhoc_meals where id = '${mid}'`)).toHaveLength(0);
});

test("0030: a household's Sainsbury's orders are its own, one row per order number, with known statuses", async () => {
  const { hid, wid } = await weekFor(OWNER);
  await as(OWNER, `insert into sainsbury_orders (household_id, plan_week_id, order_number, status, items) values ('${hid}', '${wid}', '1358318680', 'confirmed', '[{"name":"Eggs","qty":1,"price":3.4}]')`);
  expect(await as(STRANGER, 'select * from sainsbury_orders')).toHaveLength(0);
  expect(await fails(OWNER, `insert into sainsbury_orders (household_id, order_number, status) values ('${hid}', '1358318680', 'confirmed')`)).toMatch(/duplicate key/);
  expect(await fails(OWNER, `insert into sainsbury_orders (household_id, order_number, status) values ('${hid}', '2', 'lost')`)).toMatch(/check constraint/);
  expect(await fails(STRANGER, `insert into sainsbury_orders (household_id, order_number, status) values ('${hid}', '3', 'confirmed')`)).toMatch(/row-level security/);
});

test('0009: a recipe link import belongs to its household, needs an http link, and has known statuses', async () => {
  const { hid } = await recipeFor(OWNER);
  const iid = await one(OWNER, `insert into recipe_imports (household_id, url) values ('${hid}', 'https://www.bbcgoodfood.com/recipes/x') returning id`);
  expect(await one(OWNER, `select status from recipe_imports where id = '${iid}'`)).toBe('requested');
  expect(await as(STRANGER, 'select * from recipe_imports')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into recipe_imports (household_id, url) values ('${hid}', 'https://a.b/c')`)).toMatch(/row-level security/);
  expect(await fails(OWNER, `insert into recipe_imports (household_id, url) values ('${hid}', 'javascript:alert(1)')`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into recipe_imports (household_id, url, note) values ('${hid}', 'https://a.b/c', '${'x'.repeat(301)}')`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `update recipe_imports set status = 'busy' where id = '${iid}'`)).toMatch(/check constraint/);
});

test("0009: recipes can come from the web", async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `update recipes set source = 'web', source_url = 'https://example.com/r' where id = '${rid}'`);
  expect(await one(OWNER, `select source from recipes where id = '${rid}'`)).toBe('web');
});

test('0010: a rework request belongs to its household, names a recipe, and needs a short request', async () => {
  const { hid, rid } = await recipeFor(OWNER);
  const wid = await one(OWNER, `insert into recipe_reworks (household_id, recipe_id, request) values ('${hid}', '${rid}', 'Use the Anova for the chicken') returning id`);
  expect(await one(OWNER, `select status from recipe_reworks where id = '${wid}'`)).toBe('requested');
  expect(await as(STRANGER, 'select * from recipe_reworks')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into recipe_reworks (household_id, recipe_id, request) values ('${hid}', '${rid}', 'x')`)).toMatch(/row-level security/);
  expect(await fails(OWNER, `insert into recipe_reworks (household_id, recipe_id, request) values ('${hid}', '${rid}', '  ')`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into recipe_reworks (household_id, recipe_id, request) values ('${hid}', '${rid}', '${'x'.repeat(1001)}')`)).toMatch(/check constraint/);
  await as(OWNER, `delete from recipes where id = '${rid}'`);
  expect(await as(OWNER, 'select * from recipe_reworks')).toHaveLength(0);
});

test('0010: replace_recipe_contents keeps a photo the caller passes for a renamed step', async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, image_path, image_source, photo_hint)
    values ('${rid}', 'finish', 1, 'Simmer', 'old', 'x.jpg', 'own', 'pan')`);
  const steps = JSON.stringify([{ phase: 'finish', position: 1, title: 'Simmer gently', body: 'new', image_path: 'x.jpg', image_source: 'own', photo_hint: 'pan' }]);
  await one(OWNER, `select replace_recipe_contents('${rid}', '[]', '${steps}')`);
  expect(await as(OWNER, 'select title, image_path, image_source, photo_hint from recipe_steps'))
    .toEqual([{ title: 'Simmer gently', image_path: 'x.jpg', image_source: 'own', photo_hint: 'pan' }]);
});

test('0010: save_recipe changes the recipe and its contents together, and nothing when the contents are bad', async () => {
  const { rid } = await recipeFor(OWNER);
  const steps = JSON.stringify([{ phase: 'finish', position: 1, title: 'Roast', body: 'In the Anova', machine: 'apo' }]);
  await one(OWNER, `select save_recipe('${rid}', '{"title":"New name","equipment":["apo","meater"],"slug":"hacked","household_id":"${STRANGER}"}', '[]', '${steps}')`);
  expect(await as(OWNER, `select title, equipment, slug != 'hacked' as kept_slug from recipes where id = '${rid}'`))
    .toEqual([{ title: 'New name', equipment: ['apo', 'meater'], kept_slug: true }]);
  const bad = JSON.stringify([{ phase: 'later', position: 1, title: 'x', body: 'x' }]);
  expect(await fails(OWNER, `select save_recipe('${rid}', '{"title":"Half saved"}', '[]', '${bad}')`)).toMatch(/check constraint/);
  expect(await one(OWNER, `select title from recipes where id = '${rid}'`)).toBe('New name');
  expect(await fails(STRANGER, `select save_recipe('${rid}', '{"title":"x"}', '[]', '[]')`)).toMatch(/recipe_not_found/);
});

test('0011: freezer items belong to their household and keep portions ≥ 0', async () => {
  const { hid, rid } = await recipeFor(OWNER);
  const pid = await one(OWNER, `insert into prepared_items (household_id, recipe_id, name, portions) values ('${hid}', '${rid}', 'Curry paste', 3) returning id`);
  expect(await one(OWNER, `select location from prepared_items where id = '${pid}'`)).toBe('freezer');
  expect(await as(STRANGER, 'select * from prepared_items')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into prepared_items (household_id, name, portions) values ('${hid}', 'x', 1)`)).toMatch(/row-level security/);
  expect(await fails(OWNER, `update prepared_items set portions = -1 where id = '${pid}'`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into prepared_items (household_id, name, portions) values ('${hid}', '  ', 1)`)).toMatch(/check constraint/);
  await as(OWNER, `delete from recipes where id = '${rid}'`);
  expect(await one(OWNER, `select recipe_id from prepared_items where id = '${pid}'`)).toBeNull();
});

test("0011: a dinner's batch plan only takes the four values", async () => {
  const { wid } = await weekFor(OWNER);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, batch) values ('${wid}', '2026-10-31', 'dinner', 'cook', 'make')`);
  expect(await fails(OWNER, `update meal_slots set batch = 'later' where plan_week_id = '${wid}'`)).toMatch(/check constraint/);
});

test("0011: save_recipe saves a recipe's batch", async () => {
  const { rid } = await recipeFor(OWNER);
  const batch = JSON.stringify({ name: 'Curry paste', group: 'The paste', steps: ['Blitz'], makes: 4, freezer_days: 90 });
  await one(OWNER, `select save_recipe('${rid}', '{"title":"T","batch":${batch}}', '[]', '[]')`);
  expect(await one(OWNER, `select batch->>'name' from recipes where id = '${rid}'`)).toBe('Curry paste');
  expect(await one(OWNER, `select title from recipes where id = '${rid}'`)).toBe('T');
});

test("0011: a Sainsbury's order is recorded once per household", async () => {
  const { hid } = await recipeFor(OWNER);
  await as(OWNER, `insert into pantry_orders (household_id, order_ref) values ('${hid}', '123456')`);
  expect(await fails(OWNER, `insert into pantry_orders (household_id, order_ref) values ('${hid}', '123456')`)).toMatch(/duplicate key/);
  expect(await as(STRANGER, 'select * from pantry_orders')).toHaveLength(0);
});

test('0012: start_fresh clears the plans and Spar list, and leaves Claude\'s My Week entries for the Cookidoo task to remove', async () => {
  const { hid, rid, wid } = await cookidooWeek(OWNER);
  await as(OWNER, `update recipes set cookidoo_url = 'https://cookidoo.co.uk/created-recipes/en-GB/01X' where id = '${rid}'`);
  await as(OWNER, `update meal_slots set cookidoo_recipe_id = '${rid}' where plan_week_id = '${wid}' and slot = 'dinner'`);
  await as(OWNER, `insert into quick_shop_items (household_id, name) values ('${hid}', 'Coriander')`);
  const id = await one(OWNER, `select start_fresh('${hid}')`);
  expect(await as(OWNER, 'select * from plan_weeks')).toHaveLength(0);
  expect(await as(OWNER, 'select * from meal_slots')).toHaveLength(0);
  expect(await as(OWNER, 'select * from quick_shop_items')).toHaveLength(0);
  const [req] = await as(OWNER, `select trolley_status, cookidoo_status, my_week from fresh_starts where id = '${id}'`);
  expect(req.trolley_status).toBe('requested');
  expect(req.cookidoo_status).toBe('requested');
  expect(req.my_week).toEqual([expect.objectContaining({ url: 'https://cookidoo.co.uk/created-recipes/en-GB/01X' })]);
  expect(await as(OWNER, 'select title from recipes')).toHaveLength(1);
});

test("0012: a stranger can't start fresh for another household or see its requests", async () => {
  const { hid } = await cookidooWeek(OWNER);
  expect(await fails(STRANGER, `select start_fresh('${hid}')`)).toMatch(/not_a_member|row-level security/);
  await one(OWNER, `select start_fresh('${hid}')`);
  expect(await as(STRANGER, 'select * from fresh_starts')).toHaveLength(0);
  expect(await as(OWNER, 'select * from plan_weeks')).toHaveLength(0);
});

test('0013: recipes and dinners can carry a roast description', async () => {
  const { rid, wid } = await cookidooWeek(OWNER);
  await as(OWNER, `update recipes set roast = '{"part":"side","mains":["beef"],"steps":[]}' where id = '${rid}'`);
  expect(await one(OWNER, `select roast->>'part' from recipes where id = '${rid}'`)).toBe('side');
  await as(OWNER, `update meal_slots set roast = '{"main":"beef","sides":["roasties"],"people":15,"serve":"13:30"}' where plan_week_id = '${wid}' and slot = 'dinner'`);
  expect(await one(OWNER, `select roast->>'serve' from meal_slots where plan_week_id = '${wid}' and slot = 'dinner'`)).toBe('13:30');
});

// 0014: Claude plans the week. The Mac (service key, no role) saves; members only ask.
const svc = async (sql) => { await db.exec('reset role'); return (await db.query(sql)).rows; };
async function weekRequest(uid, weekStart = '2026-10-26') {
  const { hid, rid } = await recipeFor(uid);
  const req = await one(uid, `insert into week_plan_requests (household_id, week_start, note) values ('${hid}', '${weekStart}', 'Busy Wednesday') returning id`);
  return { hid, rid, req };
}
const claudeSlots = (rid) => JSON.stringify([
  { date: '2026-10-26', slot: 'breakfast', recipe_id: null, mode: 'routine', portions: null, guests: 0, locked: false, reason: 'Baked oats', source_date: null },
  { date: '2026-10-26', slot: 'dinner', recipe_id: rid, mode: 'cook', portions: 3.5, guests: 0, locked: false, reason: 'Uses the ginger', source_date: null },
]);

test('0014: one open plan request per week, and strangers see none', async () => {
  const { hid } = await weekRequest(OWNER);
  expect(await fails(OWNER, `insert into week_plan_requests (household_id, week_start) values ('${hid}', '2026-10-26')`)).toMatch(/duplicate key/);
  await svc(`update week_plan_requests set status = 'failed'`);
  await as(OWNER, `insert into week_plan_requests (household_id, week_start) values ('${hid}', '2026-10-26')`);
  expect(await as(STRANGER, 'select * from week_plan_requests')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into week_plan_requests (household_id, week_start) values ('${hid}', '2026-11-02')`)).toMatch(/row-level security/);
});

test('0014: save_claude_week makes a new week and closes the request', async () => {
  const { rid, req } = await weekRequest(OWNER);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'A fish-forward week')`);
  const [w] = await as(OWNER, `select status, planned_by, summary, days from plan_weeks where week_start = '2026-10-26'`);
  expect(w).toEqual({ status: 'draft', planned_by: 'claude', summary: 'A fish-forward week', days: 7 });
  expect(await one(OWNER, `select reason from meal_slots where slot = 'dinner'`)).toBe('Uses the ginger');
  expect(await one(OWNER, `select status from week_plan_requests where id = '${req}'`)).toBe('done');
});

test('0014: save_claude_week replaces a draft week when asked to replan it', async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  await svc(`update week_plan_requests set replace = true where id = '${req}'`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-10-26') returning id`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode) values ('${wid}', '2026-10-27', 'dinner', 'out')`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S')`);
  expect(await as(OWNER, 'select date from meal_slots')).toHaveLength(2);
  expect(await one(OWNER, `select planned_by from plan_weeks where id = '${wid}'`)).toBe('claude');
});

test('0014: save_claude_week never touches an approved week, or saves without a claimed request', async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start, status) values ('${hid}', '2026-10-26', 'approved') returning id`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode) values ('${wid}', '2026-10-27', 'dinner', 'out')`);
  expect(await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S')`).then(() => null, (e) => e.message)).toMatch(/not_planning/);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  expect(await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S')`).then(() => null, (e) => e.message)).toMatch(/week_approved/);
  expect(await as(OWNER, 'select mode from meal_slots')).toEqual([{ mode: 'out' }]);
});

test("0014: save_claude_week refuses another household's recipe, and members can't call it", async () => {
  const { req } = await weekRequest(OWNER);
  const { rid: theirs } = await recipeFor(STRANGER, 'other');
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  expect(await svc(`select save_claude_week('${req}', 7, '${claudeSlots(theirs)}', 'S')`).then(() => null, (e) => e.message)).toMatch(/unknown_recipe/);
  expect(await as(OWNER, 'select * from plan_weeks')).toHaveLength(0);
  expect(await fails(OWNER, `select save_claude_week('${req}', 7, '[]', 'S')`)).toMatch(/permission denied/);
});

test('0014: a plain request never overwrites a week made since (e.g. the 7pm backup the owner then edited)', async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-10-26') returning id`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode) values ('${wid}', '2026-10-27', 'dinner', 'out')`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  expect(await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S')`).then(() => null, (e) => e.message)).toMatch(/week_exists/);
  expect(await as(OWNER, 'select mode from meal_slots')).toEqual([{ mode: 'out' }]);
});

test('0014: members only ask (requested, on a Monday) or cancel; only the Mac plans', async () => {
  const { hid, req } = await weekRequest(OWNER);
  expect(await fails(OWNER, `insert into week_plan_requests (household_id, week_start, status) values ('${hid}', '2026-11-02', 'planning')`)).toMatch(/row-level security/);
  expect(await fails(OWNER, `insert into week_plan_requests (household_id, week_start) values ('${hid}', '2026-11-03')`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `update week_plan_requests set status = 'done' where id = '${req}'`)).toMatch(/row-level security/);
  await as(OWNER, `update week_plan_requests set status = 'failed', summary = 'Cancelled' where id = '${req}'`);
  expect(await one(OWNER, `select status from week_plan_requests where id = '${req}'`)).toBe('failed');
});

test("0015: a day's meal can carry tonight's version, and members can set it", async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-11-16') returning id`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, version) values ('${wid}', '2026-11-16', 'dinner', 'cook', '{"based_on":"x","note":"Yoghurt tonight"}'::jsonb)`);
  expect(await one(OWNER, `select version->>'note' from meal_slots`)).toBe('Yoghurt tonight');
  expect(await as(STRANGER, 'select version from meal_slots')).toHaveLength(0);
});

test("0015: tonight's version is cleared by the database when the day's recipe changes or it isn't cooked", async () => {
  const { hid, rid } = await recipeFor(OWNER, 'a');
  const other = await one(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions)
    values ('${hid}', 'b', 'Other', 'meal', 'own_doc', 4) returning id`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-11-16') returning id`);
  const v = `'{"based_on":"${rid}","note":"x"}'::jsonb`;
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, recipe_id, version) values ('${wid}', '2026-11-16', 'dinner', 'cook', '${rid}', ${v})`);
  await as(OWNER, `update meal_slots set portions = 4`);
  expect(await one(OWNER, `select version->>'note' from meal_slots`)).toBe('x');
  await as(OWNER, `update meal_slots set recipe_id = '${other}'`);
  expect(await one(OWNER, `select version from meal_slots`)).toBeNull();
  await as(OWNER, `update meal_slots set recipe_id = '${rid}', version = ${v}`);
  await as(OWNER, `update meal_slots set mode = 'out', recipe_id = null`);
  expect(await one(OWNER, `select version from meal_slots`)).toBeNull();
});

test('0016: chopping photos are kept once per ingredient and cut, for the household only', async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  await as(OWNER, `insert into prep_photos (household_id, key, label, path) values ('${hid}', 'potato|halved', 'potato, halved', 'p.jpg')`);
  expect(await fails(OWNER, `insert into prep_photos (household_id, key, label, path) values ('${hid}', 'potato|halved', 'potato, halved', 'q.jpg')`)).toMatch(/duplicate key/);
  expect(await as(STRANGER, 'select * from prep_photos')).toHaveLength(0);
  expect(await fails(STRANGER, `insert into prep_photos (household_id, key, label, path) values ('${hid}', 'x', 'x', 'x.jpg')`)).toMatch(/row-level security/);
});

test('0017: a step picture description can be thorough (up to 600 characters), not unlimited', async () => {
  const { rid } = await recipeFor(OWNER);
  const long = 'x'.repeat(600);
  await as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, photo_hint) values ('${rid}', 'finish', 1, 'A', 'b', '${long}')`);
  expect(await one(OWNER, `select length(photo_hint) from recipe_steps where recipe_id = '${rid}'`)).toBe(600);
  await expect(as(OWNER, `insert into recipe_steps (recipe_id, phase, position, title, body, photo_hint) values ('${rid}', 'finish', 2, 'B', 'b', '${long}x')`)).rejects.toThrow();
});

test("0018: a dinner's prep ahead defaults to ahead and members can set it", async () => {
  const hid = await one(OWNER, `select create_household('Home')`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2026-11-16') returning id`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode) values ('${wid}', '2026-11-17', 'dinner', 'cook')`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('ahead');
  await as(OWNER, `update meal_slots set prep_ahead = 'on_the_day'`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('on_the_day');
  await as(OWNER, `update meal_slots set prep_ahead = 'missed'`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('missed');
  expect(await fails(OWNER, `update meal_slots set prep_ahead = 'later'`)).toMatch(/check constraint/);
  expect(await as(STRANGER, 'select prep_ahead from meal_slots')).toHaveLength(0);
});

test("0018: prep ahead goes back to ahead when the dinner's recipe changes or it isn't cooked", async () => {
  const { hid, rid } = await recipeFor(OWNER, 'a');
  const other = await one(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions)
    values ('${hid}', 'b', 'Other', 'meal', 'own_doc', 4) returning id`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2099-01-05') returning id`);
  // A day still to come: a dinner swapped on its own day (or after) is missed instead (the test below).
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, recipe_id, prep_ahead) values ('${wid}', '2099-01-06', 'dinner', 'cook', '${rid}', 'on_the_day')`);
  await as(OWNER, `update meal_slots set portions = 4`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('on_the_day');
  await as(OWNER, `update meal_slots set recipe_id = '${other}'`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('ahead');
  await as(OWNER, `update meal_slots set prep_ahead = 'missed'`);
  await as(OWNER, `update meal_slots set mode = 'out', recipe_id = null`);
  expect(await one(OWNER, `select prep_ahead from meal_slots`)).toBe('ahead');
});

test('0018: steps carry needs the night before, kept through save_recipe by phase and title', async () => {
  const { rid } = await recipeFor(OWNER);
  const step = (title, extra = '') => `{"phase":"prep_8pm","position":1,"title":"${title}","body":"b"${extra}}`;
  await one(OWNER, `select save_recipe('${rid}', '{"title":"T"}', '[]', '[${step('Marinate', ',"needs_night_before":true')}]')`);
  expect(await one(OWNER, `select needs_night_before from recipe_steps where recipe_id = '${rid}'`)).toBe(true);
  await one(OWNER, `select save_recipe('${rid}', '{"title":"T"}', '[]', '[${step('Marinate')}]')`);
  expect(await one(OWNER, `select needs_night_before from recipe_steps where recipe_id = '${rid}'`)).toBe(true);
  await one(OWNER, `select save_recipe('${rid}', '{"title":"T"}', '[]', '[${step('Marinate', ',"needs_night_before":false')}]')`);
  expect(await one(OWNER, `select needs_night_before from recipe_steps where recipe_id = '${rid}'`)).toBe(false);
  await one(OWNER, `select save_recipe('${rid}', '{"title":"T"}', '[]', '[${step('Make the sauce')}]')`);
  expect(await one(OWNER, `select needs_night_before from recipe_steps where recipe_id = '${rid}'`)).toBe(false);
});

test("0018: a dinner swapped on its own day (or after) has had no prep, so it's missed, not done", async () => {
  const { hid, rid } = await recipeFor(OWNER, 'a');
  const other = await one(OWNER, `insert into recipes (household_id, slug, title, kind, source, base_portions)
    values ('${hid}', 'b', 'Other', 'meal', 'own_doc', 4) returning id`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start) values ('${hid}', '2020-01-06') returning id`);
  const today = await one(OWNER, `select (now() at time zone 'Europe/London')::date::text`);
  await as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode, recipe_id) values ('${wid}', '${today}', 'dinner', 'cook', '${rid}'), ('${wid}', '2099-01-05', 'dinner', 'cook', '${rid}')`);
  await as(OWNER, `update meal_slots set recipe_id = '${other}'`);
  expect(await one(OWNER, `select prep_ahead from meal_slots where date = '${today}'`)).toBe('missed');
  expect(await one(OWNER, `select prep_ahead from meal_slots where date = '2099-01-05'`)).toBe('ahead');
});

test("0019: a recipe's main-photo description, up to 600 characters", async () => {
  const { rid } = await recipeFor(OWNER);
  await as(OWNER, `update recipes set hero_hint = '${'x'.repeat(600)}' where id = '${rid}'`);
  expect(await one(OWNER, `select length(hero_hint) from recipes where id = '${rid}'`)).toBe(600);
  await expect(as(OWNER, `update recipes set hero_hint = '${'x'.repeat(601)}' where id = '${rid}'`)).rejects.toThrow();
});

test("0020: save_claude_week keeps the week's own cooking times, on a new week and a replan; the old call still works", async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S', '{"2026-10-28": 120}')`);
  expect(await one(OWNER, `select cooking_minutes from plan_weeks where week_start = '2026-10-26'`)).toEqual({ '2026-10-28': 120 });
  await svc(`update week_plan_requests set status = 'failed' where id = '${req}'`);
  const req2 = await one(OWNER, `insert into week_plan_requests (household_id, week_start, replace) values ('${hid}', '2026-10-26', true) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req2}'`);
  await svc(`select save_claude_week('${req2}', 7, '${claudeSlots(rid)}', 'S')`);
  expect(await one(OWNER, `select cooking_minutes from plan_weeks where week_start = '2026-10-26'`)).toBeNull();
  expect(await fails(OWNER, `select save_claude_week('${req2}', 7, '[]', 'S', null)`)).toMatch(/permission denied/);
});

test('0021: a recipe can say which week Claude added it for while planning', async () => {
  const { hid } = await weekRequest(OWNER);
  const id = await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, planned_for) values ('${hid}', 'made-up', 'Made up', 'meal', 'active', 'claude', 4, '2026-10-26') returning id`);
  expect(await one(OWNER, `select planned_for::text from recipes where id = '${id}'`)).toBe('2026-10-26');
});

test("0022: a plan request carries the week's choices; save_claude_week saves the week's office and prep days; the 5-argument call still works", async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  await svc(`update week_plan_requests set status = 'failed' where id = '${req}'`);
  const withChoices = await one(OWNER, `insert into week_plan_requests (household_id, week_start, note, choices) values ('${hid}', '2026-10-26', 'hi', '{"nightsOff": ["2026-10-28"]}') returning id`);
  expect(await one(OWNER, `select choices from week_plan_requests where id = '${withChoices}'`)).toEqual({ nightsOff: ['2026-10-28'] });
  await svc(`update week_plan_requests set status = 'planning' where id = '${withChoices}'`);
  await svc(`select save_claude_week('${withChoices}', 7, '${claudeSlots(rid)}', 'S', null, '{"${OWNER}": [0, 2]}', '{6}')`);
  expect(await one(OWNER, `select office_days from plan_weeks where week_start = '2026-10-26'`)).toEqual({ [OWNER]: [0, 2] });
  expect(await one(OWNER, `select prep_days from plan_weeks where week_start = '2026-10-26'`)).toEqual([6]);
  const req2 = await one(OWNER, `insert into week_plan_requests (household_id, week_start, replace) values ('${hid}', '2026-10-26', true) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req2}'`);
  await svc(`select save_claude_week('${req2}', 7, '${claudeSlots(rid)}', 'S', null)`);
  expect(await one(OWNER, `select office_days from plan_weeks where week_start = '2026-10-26'`)).toBeNull();
  expect(await one(OWNER, `select prep_days from plan_weeks where week_start = '2026-10-26'`)).toBeNull();
  expect(await fails(OWNER, `select save_claude_week('${req2}', 7, '[]', 'S', null, null, null)`)).toMatch(/permission denied/);
});

test('0023: snack recipes with nutrition and keeping days; morning and afternoon snack slots', async () => {
  const { hid, req } = await weekRequest(OWNER);
  const sid = await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, keeps_days, nutrition) values ('${hid}', 'hummus', 'Hummus', 'snack', 'active', 'claude', 4, 4, '{"protein_g": 6}') returning id`);
  expect(await one(OWNER, `select keeps_days from recipes where id = '${sid}'`)).toBe(4);
  await expect(as(OWNER, `update recipes set keeps_days = 9 where id = '${sid}'`)).rejects.toThrow();
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  const slots = JSON.stringify([
    { date: '2026-10-26', slot: 'snack_am', recipe_id: sid, mode: 'cook', portions: 6 },
    { date: '2026-10-27', slot: 'snack_am', recipe_id: sid, mode: 'leftovers', source_date: '2026-10-26' },
  ]);
  await svc(`select save_claude_week('${req}', 7, '${slots}', 'S')`);
  expect(await one(OWNER, `select count(*)::int from meal_slots where slot = 'snack_am'`)).toBe(2);
  await expect(as(OWNER, `insert into meal_slots (plan_week_id, date, slot, mode) select id, '2026-10-28', 'snack_lunch', 'cook' from plan_weeks limit 1`)).rejects.toThrow();
});

test("0024: each member's daily targets", async () => {
  const { hid } = await weekRequest(OWNER);
  const mid = await one(OWNER, `insert into members (household_id, name, kind, portion_weight, targets) values ('${hid}', 'A', 'adult', 1.25, '{"kcal": 2000, "protein_g": 90}') returning id`);
  expect(await one(OWNER, `select targets from members where id = '${mid}'`)).toEqual({ kcal: 2000, protein_g: 90 });
});

test("0025: a week's proposed meal partners are saved with Claude's week, replaced with it, and kept on approval", async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  const a = await one(OWNER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'A', 'adult', 1.25) returning id`);
  const b = await one(OWNER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'B', 'adult', 1.25) returning id`);
  await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, keeps_days) values ('${hid}', 'boiled-egg', 'Boiled egg', 'snack', 'active', 'claude', 1, 4) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  const partners = JSON.stringify({ 'Overnight oats': { [a]: [{ recipe: 'boiled-egg', qty: 2 }] } });
  await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S', null, null, null, null, '${partners}')`);
  expect(await one(OWNER, `select new_partners from plan_weeks where week_start = '2026-10-26'`)).toEqual(JSON.parse(partners));
  // A replan with no partners replaces the draft's.
  const req2 = await one(OWNER, `insert into week_plan_requests (household_id, week_start, replace) values ('${hid}', '2026-10-26', true) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req2}'`);
  await svc(`select save_claude_week('${req2}', 7, '${claudeSlots(rid)}', 'S')`);
  expect(await one(OWNER, `select new_partners from plan_weeks where week_start = '2026-10-26'`)).toBeNull();
  // Approval keeps the proposed partners, merged per meal and per person.
  const wid = await one(OWNER, `select id from plan_weeks where week_start = '2026-10-26'`);
  await svc(`update settings set data = '{"meal_partners": {"Overnight oats": {"${b}": [{"recipe": "boiled-egg", "qty": 1}]}, "Baked oats": {"${a}": []}}}' where household_id = '${hid}'`);
  await svc(`update plan_weeks set new_partners = '${partners}' where id = '${wid}'`);
  await as(OWNER, `select approve_week('${wid}')`);
  expect(await one(OWNER, `select data->'meal_partners' from settings where household_id = '${hid}'`)).toEqual({
    'Overnight oats': { [a]: [{ recipe: 'boiled-egg', qty: 2 }], [b]: [{ recipe: 'boiled-egg', qty: 1 }] }, 'Baked oats': { [a]: [] },
  });
  expect(await one(OWNER, `select new_partners from plan_weeks where id = '${wid}'`)).toBeNull();
});

test('0026: recipes that can be snacks, and quick snacks', async () => {
  const { hid, rid } = await weekRequest(OWNER);
  await as(OWNER, `update recipes set snack_ok = true, snack_portions = 8 where id = '${rid}'`);
  expect(await one(OWNER, `select snack_portions from recipes where id = '${rid}'`)).toBe(8);
  await expect(as(OWNER, `update recipes set snack_portions = 0 where id = '${rid}'`)).rejects.toThrow();
  expect(await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, quick) values ('${hid}', 'apple-almonds', 'Apple & almonds', 'snack', 'active', 'own_doc', 1, true) returning quick`)).toBe(true);
});

test("0031: the week's snack list: the household's own, saved with Claude's week, and a replan keeps the household's", async () => {
  const { hid, rid, req } = await weekRequest(OWNER);
  const oat = await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, keeps_days) values ('${hid}', 'oatcakes', 'Oatcakes', 'snack', 'active', 'claude', 12, 7) returning id`);
  const pots = await one(OWNER, `insert into recipes (household_id, slug, title, kind, status, source, base_portions, keeps_days) values ('${hid}', 'chia-pots', 'Chia pots', 'snack', 'active', 'claude', 4, 4) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req}'`);
  const list = (rows) => JSON.stringify(rows.map(([recipe_id, make_date, batches]) => ({ recipe_id, make_date, batches })));
  await svc(`select save_claude_week('${req}', 7, '${claudeSlots(rid)}', 'S', null, null, null, '${list([[oat, '2026-10-25', 1], [pots, '2026-10-28', 2]])}', null)`);
  const wid = await one(OWNER, `select id from plan_weeks where week_start = '2026-10-26'`);
  expect(await as(OWNER, `select make_date::text, batches::float as batches, added_by from week_snacks order by make_date`)).toEqual([
    { make_date: '2026-10-25', batches: 1, added_by: 'claude' }, { make_date: '2026-10-28', batches: 2, added_by: 'claude' },
  ]);
  expect(await as(STRANGER, 'select * from week_snacks')).toHaveLength(0);
  // The household adds and changes their own; no more than 6 batches; never another household's recipe.
  await as(OWNER, `insert into week_snacks (plan_week_id, recipe_id, make_date) values ('${wid}', '${pots}', '2026-10-26')`);
  expect(await fails(OWNER, `update week_snacks set batches = 7`)).toMatch(/check constraint/);
  expect(await fails(OWNER, `insert into week_snacks (plan_week_id, recipe_id, make_date) values ('${wid}', '${pots}', '2026-10-26')`)).toMatch(/duplicate key/);
  const theirs = (await recipeFor(PARTNER)).rid;
  expect(await fails(OWNER, `insert into week_snacks (plan_week_id, recipe_id, make_date) values ('${wid}', '${theirs}', '2026-10-27')`)).toMatch(/row-level security/);
  expect(await fails(STRANGER, `insert into week_snacks (plan_week_id, recipe_id, make_date) values ('${wid}', '${pots}', '2026-10-27')`)).toMatch(/row-level security/);
  // A replan: Claude's old snacks go, the household's stays, and Claude's clashing one is skipped.
  const req2 = await one(OWNER, `insert into week_plan_requests (household_id, week_start, replace) values ('${hid}', '2026-10-26', true) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req2}'`);
  await svc(`select save_claude_week('${req2}', 7, '${claudeSlots(rid)}', 'S', null, null, null, '${list([[pots, '2026-10-26', 3], [oat, '2026-10-27', 1]])}', null)`);
  expect(await as(OWNER, `select make_date::text, batches::float as batches, added_by from week_snacks order by make_date`)).toEqual([
    { make_date: '2026-10-26', batches: 1, added_by: 'household' }, { make_date: '2026-10-27', batches: 1, added_by: 'claude' },
  ]);
  // Another household's recipe can't come in with Claude's week.
  const req3 = await one(OWNER, `insert into week_plan_requests (household_id, week_start, replace) values ('${hid}', '2026-10-26', true) returning id`);
  await svc(`update week_plan_requests set status = 'planning' where id = '${req3}'`);
  await expect(svc(`select save_claude_week('${req3}', 7, '${claudeSlots(rid)}', 'S', null, null, null, '${list([[theirs, '2026-10-27', 1]])}', null)`)).rejects.toThrow(/unknown_recipe/);
});

test("0031: last week's per-person snacks become the week's list", async () => {
  // Runs the migrations up to 0030 with snack_eats rows, then 0031's backfill.
  const sql = readFileSync('supabase/migrations/0031_week_snacks.sql', 'utf8');
  const backfill = sql.slice(sql.indexOf('insert into public.week_snacks'), sql.indexOf('on conflict do nothing;') + 'on conflict do nothing;'.length);
  const { hid, rid } = await weekRequest(OWNER);
  const a = await one(OWNER, `insert into members (household_id, name, kind, portion_weight) values ('${hid}', 'A', 'adult', 1.25) returning id`);
  const wid = await one(OWNER, `insert into plan_weeks (household_id, week_start, days) values ('${hid}', '2026-11-02', 7) returning id`);
  for (const [date, slot, by] of [['2026-11-02', 'snack_am', 'claude'], ['2026-11-03', 'snack_am', 'household'], ['2026-11-04', 'snack_pm', 'claude']]) {
    await svc(`insert into snack_eats (plan_week_id, date, slot, member_id, recipe_id, qty, make_date, added_by) values ('${wid}', '${date}', '${slot}', '${a}', '${rid}', 1, '${date === '2026-11-04' ? '2026-11-04' : '2026-11-01'}', '${by}')`);
  }
  await svc(backfill);
  expect(await as(OWNER, `select make_date::text, batches::float as batches, added_by from week_snacks order by make_date`)).toEqual([
    { make_date: '2026-11-01', batches: 1, added_by: 'household' }, { make_date: '2026-11-04', batches: 1, added_by: 'claude' },
  ]);
});

test('0027: the ad-hoc plan is the household\'s own and clears on its own', async () => {
  const { hid, rid } = await weekRequest(OWNER);
  await as(OWNER, `insert into adhoc_meals (household_id, recipe_id, meal, portions) values ('${hid}', '${rid}', 'dinner', 4)`);
  await as(OWNER, `insert into adhoc_items (household_id, name) values ('${hid}', 'Toothpaste')`);
  await as(OWNER, `insert into adhoc_ticks (household_id, item_key, ticked) values ('${hid}', 'extra|x', true)`);
  await as(OWNER, `insert into quick_shop_items (household_id, name) values ('${hid}', 'Milk')`);
  for (const t of ['adhoc_meals', 'adhoc_items', 'adhoc_ticks']) {
    expect(await one(OWNER, `select count(*)::int from ${t}`)).toBe(1);
    expect(await one(STRANGER, `select count(*)::int from ${t}`)).toBe(0);
  }
  expect(await fails(STRANGER, `insert into adhoc_items (household_id, name) values ('${hid}', 'X')`)).toMatch(/row-level security/);
  expect(await fails(OWNER, `insert into adhoc_meals (household_id, recipe_id, meal, portions) values ('${hid}', '${rid}', 'breakfast', 4)`)).toMatch(/check/);
  for (const t of ['adhoc_meals', 'adhoc_items', 'adhoc_ticks']) await as(OWNER, `delete from ${t} where household_id = '${hid}'`);
  expect(await one(OWNER, `select count(*)::int from quick_shop_items`)).toBe(1);
});

test('0027: Start fresh clears the ad-hoc plan too', async () => {
  const { hid, rid } = await weekRequest(OWNER);
  await as(OWNER, `insert into adhoc_meals (household_id, recipe_id, meal, portions) values ('${hid}', '${rid}', 'dinner', 4)`);
  await as(OWNER, `insert into adhoc_items (household_id, name) values ('${hid}', 'Toothpaste')`);
  await as(OWNER, `insert into adhoc_ticks (household_id, item_key, ticked) values ('${hid}', 'cupboard-need|x', true)`);
  await one(OWNER, `select start_fresh('${hid}')`);
  for (const t of ['adhoc_meals', 'adhoc_items', 'adhoc_ticks']) expect(await one(OWNER, `select count(*)::int from ${t}`)).toBe(0);
});
