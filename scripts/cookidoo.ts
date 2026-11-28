// Helper for syncing approved menus to Cookidoo (see docs/playbooks/cookidoo.md). It never touches Cookidoo itself:
// Claude does that in Chrome. Record/finish commands read JSON on stdin so page text never goes through a shell.
//   npx tsx scripts/cookidoo.ts pending --household <id>          waiting syncs (cheap: no browsing)
//   npx tsx scripts/cookidoo.ts claim --run <id>                  marks a sync 'filling' so no other check takes it
//   npx tsx scripts/cookidoo.ts plan --run <id>                   what to send and what to change in My Week
//   npx tsx scripts/cookidoo.ts record-recipe --household <id> < r.json   {"recipeId","url","portions"}
//   npx tsx scripts/cookidoo.ts record-day --run <id> < d.json            {"date","recipeId"|null,"portions"?}
//   npx tsx scripts/cookidoo.ts finish < f.json                           {"run","status":"done"|"failed","summary"}
//   npx tsx scripts/cookidoo.ts record-own --household <id> < o.json      {"slug","url"} an imported recipe's original
// One recipe sent on its own from its card ("Send to Cookidoo"; no My Week):
//   npx tsx scripts/cookidoo.ts send-pending --household <id>     waiting sends
//   npx tsx scripts/cookidoo.ts send-claim --send <id>            marks a send 'filling'
//   npx tsx scripts/cookidoo.ts send-plan --send <id>             what to create or edit (then record-recipe as usual)
//   npx tsx scripts/cookidoo.ts send-finish < f.json              {"run":"<send id>","status":"done"|"failed","summary"}
import { copyText, copyToUse, sendPlan, finishStatus, hasTm7Steps, myWeekChanges, portionsToSend, textHash, type CookidooCopies } from '../src/lib/cookidoo';
import type { MealSlot, RecipeDetail } from '../src/lib/types';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { arg, command, db, fail, must, read, stdin } from './cliShared';
import { parseCookidooFinish, parseRecordDay, parseRecordOwn, parseRecordRecipe } from './cookidooInput';

const STALE_MS = 2 * 60 * 60 * 1000;
/** Where a recipe's main photo is saved for Chrome to upload to Cookidoo (git-ignored, inside the project). */
const PHOTO_DIR = resolve('seed/private/cookidoo-photos');

/** Saves the recipe's main photo for upload and gives its full path; null when there's none or it can't be read
 *  (the recipe still goes, without a photo). */
async function photoFile(recipeId: string, path: string | undefined): Promise<string | null> {
  if (!path) return null;
  const { data, error } = await db.storage.from('recipe-images').download(path);
  if (error || !data) return null;
  await mkdir(PHOTO_DIR, { recursive: true });
  const file = resolve(PHOTO_DIR, `${recipeId}${extname(path) || '.jpg'}`);
  await writeFile(file, Buffer.from(await data.arrayBuffer()));
  return file;
}
type Run = { id: string; plan_week_id: string; status: string; started_at: string | null; requested_at: string };
type CookidooRecipe = RecipeDetail & { cookidoo_status: string; cookidoo_url: string | null; cookidoo_portions: number | null; cookidoo_hash: string | null; cookidoo_own_url: string | null; cookidoo_copies: CookidooCopies | null };
type Ing = RecipeDetail['ingredients'][number] & { recipe_id: string };
type Step = RecipeDetail['steps'][number] & { recipe_id: string };
const NONE = ['00000000-0000-0000-0000-000000000000'];

/** Recipes with their ingredients and steps, for the Cookidoo text. */
async function loadRecipes(ids: string[]): Promise<Map<string, CookidooRecipe>> {
  const list = ids.length ? ids : NONE;
  const [r, i, st] = await Promise.all([
    db.from('recipes').select('*').in('id', list),
    db.from('recipe_ingredients').select('*').in('recipe_id', list).order('position'),
    db.from('recipe_steps').select('*').in('recipe_id', list).order('position'),
  ]);
  const ings = must<Ing[]>(i, 'Reading ingredients');
  const steps = must<Step[]>(st, 'Reading steps');
  return new Map(must<CookidooRecipe[]>(r, 'Reading recipes').map((x) => [x.id, {
    ...x, base_portions: Number(x.base_portions),
    ingredients: ings.filter((g) => g.recipe_id === x.id).map((g) => ({ ...g, qty: g.qty === null ? null : Number(g.qty) })),
    steps: steps.filter((s) => s.recipe_id === x.id),
  }]));
}

async function pending() {
  const householdId = arg('household') ?? fail('--household is required');
  const weeks = must<{ id: string; week_start: string }[]>(await db.from('plan_weeks').select('id, week_start').eq('household_id', householdId), 'Reading weeks');
  const start = new Map(weeks.map((w) => [w.id, w.week_start]));
  const runs = must<Run[]>(await db.from('cookidoo_runs').select('id, plan_week_id, status, started_at, requested_at')
    .in('plan_week_id', weeks.length ? weeks.map((w) => w.id) : ['00000000-0000-0000-0000-000000000000'])
    .in('status', ['requested', 'filling']).order('requested_at'), 'Reading syncs');
  const waiting = [];
  for (const r of runs) {
    if (r.status === 'filling') {
      if (r.started_at && Date.now() - Date.parse(r.started_at) > STALE_MS) {
        must(await db.from('cookidoo_runs').update({ status: 'failed', summary: 'Stopped part-way (the Mac may have slept). Tap Try again on the week.', finished_at: new Date().toISOString() }).eq('id', r.id).eq('status', 'filling'), 'Closing a stalled sync');
      }
      continue;
    }
    waiting.push({ id: r.id, weekStart: start.get(r.plan_week_id) });
  }
  console.log(JSON.stringify(waiting));
}

async function claim() {
  const id = arg('run') ?? fail('--run is required');
  const rows = must<{ id: string }[]>(await db.from('cookidoo_runs').update({ status: 'filling', started_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'requested').select('id'), 'Claiming the sync');
  if (!rows.length) fail('That sync is already under way or finished.');
  console.log(`Sync ${id} claimed.`);
}

async function loadRun(id: string) {
  const run = must<Run | null>(await db.from('cookidoo_runs').select('id, plan_week_id, status, started_at, requested_at').eq('id', id).maybeSingle(), 'Reading the sync')
    ?? fail('No such sync.');
  const week = must<{ id: string; week_start: string; household_id: string; status: string }>(
    await db.from('plan_weeks').select('id, week_start, household_id, status').eq('id', run.plan_week_id).single(), 'Reading the week');
  const slots = must<MealSlot[]>(await db.from('meal_slots').select('*').eq('plan_week_id', week.id).eq('slot', 'dinner').order('date'), 'Reading dinners')
    .map((s) => ({ ...s, portions: s.portions === null ? null : Number(s.portions) }));
  return { run, week, slots };
}

async function plan() {
  const { run, week, slots } = await loadRun(arg('run') ?? fail('--run is required'));
  const planned = slots.filter((s) => s.mode === 'cook' && s.recipe_id);
  const byId = await loadRecipes([...new Set([...planned.map((s) => s.recipe_id!), ...slots.map((s) => s.cookidoo_recipe_id).filter((x): x is string => !!x)])]);
  // Only recipes with Thermomix steps go to Cookidoo (and My Week); the rest stay in the app only.
  const cooked = planned.filter((s) => { const r = byId.get(s.recipe_id!); return !!r && (hasTm7Steps(r) || !!r.cookidoo_own_url); });
  const ids = [...new Set(cooked.map((s) => s.recipe_id!))];
  // Without migration 0029 every recipe would look new and be made again: stop instead.
  if ([...byId.values()].some((r) => !('cookidoo_copies' in r))) fail('Run supabase/migrations/0029_cookidoo_copies.sql in the Supabase SQL Editor first.');
  const send = [];
  // Each portion size has its own Created Recipe: one Cookidoo already has at this size, unchanged, is reused as it is.
  const sizes = new Map<string, number | null>();
  for (const id of ids) {
    const r = byId.get(id)!;
    const portions = portionsToSend(slots, id, r.base_portions, byId);
    const text = copyText(r, portions);
    const use = copyToUse(r, portions, textHash(text));
    sizes.set(id, r.cookidoo_own_url ? null : portions);
    if (!use.why && r.cookidoo_status === 'outdated') {
      // Re-seeded with no real change: nothing to send, so it's up to date again.
      must(await db.from('recipes').update({ cookidoo_status: 'sent' }).eq('id', id), 'Marking an unchanged recipe up to date');
    }
    if (use.why) send.push({ recipeId: id, why: use.why, url: use.url, portions, text, photoFile: await photoFile(id, text.photo) });
  }
  const changes = myWeekChanges(
    cooked.map((s) => ({ date: s.date, recipeId: s.recipe_id!, portions: sizes.get(s.recipe_id!) ?? null })),
    slots.map((s) => ({ date: s.date, recipeId: s.cookidoo_recipe_id ?? null, portions: s.cookidoo_portions ?? null })));
  const named = (d: { date: string; recipeId: string; portions?: number | null }) => {
    const r = byId.get(d.recipeId);
    const copy = d.portions ? r?.cookidoo_copies?.[String(d.portions)]?.url : null;
    return { ...d, title: r?.title ?? '?', url: r?.cookidoo_own_url ?? copy ?? (d.portions ? null : r?.cookidoo_url) ?? null };
  };
  console.log(JSON.stringify({ run: { id: run.id, weekStart: week.week_start, approved: week.status === 'approved' }, send, myWeek: { add: changes.add.map(named), remove: changes.remove.map(named) } }, null, 2));
}

async function recordRecipe() {
  const householdId = arg('household') ?? fail('--household is required');
  const r = read(parseRecordRecipe, await stdin());
  const recipe = (await loadRecipes([r.recipeId])).get(r.recipeId);
  if (!recipe || recipe.household_id !== householdId) fail('That recipe is not in this household.');
  const portions = Math.ceil(r.portions);
  // The first copy made is the recipe's own link; later sizes are kept alongside it.
  const first = !recipe!.cookidoo_url;
  const withFirst = first ? { ...recipe!, cookidoo_portions: portions } : recipe!;
  // The fingerprint of exactly what was sent, so later syncs only edit it when the text really changes.
  const hash = textHash(copyText(withFirst, portions));
  const copies = { ...(recipe!.cookidoo_copies ?? {}), [String(portions)]: { url: r.url, hash } };
  must(await db.from('recipes').update({ cookidoo_status: 'sent', cookidoo_copies: copies,
    ...(first || Math.ceil(Number(recipe!.cookidoo_portions)) === portions ? { cookidoo_url: r.url, cookidoo_portions: portions, cookidoo_hash: hash } : {}) })
    .eq('id', r.recipeId).eq('household_id', householdId), 'Saving the Cookidoo link');
  console.log(`Recorded ${r.recipeId} at ${portions} portions → ${r.url} (use this link for My Week)`);
}

async function recordDay() {
  const { week } = await loadRun(arg('run') ?? fail('--run is required'));
  const d = read(parseRecordDay, await stdin());
  const rows = must<{ id: string }[]>(await db.from('meal_slots').update({ cookidoo_recipe_id: d.recipeId, cookidoo_portions: d.recipeId ? d.portions : null })
    .eq('plan_week_id', week.id).eq('date', d.date).eq('slot', 'dinner').select('id'), 'Saving the My Week entry');
  if (!rows.length) fail(`No dinner on ${d.date} in that week.`);
  console.log(`My Week ${d.date}: ${d.recipeId ?? 'cleared'}`);
}

async function finish() {
  const f = read(parseCookidooFinish, await stdin());
  const run = must<Run | null>(await db.from('cookidoo_runs').select('id, plan_week_id, status, started_at, requested_at').eq('id', f.run).maybeSingle(), 'Reading the sync')
    ?? fail('No such sync.');
  if (run.status !== 'filling') fail(`That sync is ${run.status}, not under way: nothing to finish.`);
  const status = finishStatus(run, f.status);
  const rows = must<{ id: string }[]>(await db.from('cookidoo_runs')
    .update({ status, summary: f.summary, finished_at: status === 'requested' ? null : new Date().toISOString(), started_at: status === 'requested' ? null : run.started_at })
    .eq('id', f.run).eq('status', 'filling').eq('started_at', run.started_at!).select('id'), 'Closing the sync');
  if (!rows.length) fail('That sync changed hands while finishing; leave it.');
  console.log(status === 'requested' ? `Sync ${f.run}: the week changed meanwhile, so it's queued to run again.` : `Sync ${f.run} marked ${status}.`);
}

async function recordOwn() {
  const householdId = arg('household') ?? fail('--household is required');
  const o = read(parseRecordOwn, await stdin());
  const rows = must<{ id: string }[]>(await db.from('recipes').update({ cookidoo_own_url: o.url })
    .eq('household_id', householdId).eq('slug', o.slug).select('id'), 'Saving the original Cookidoo link');
  if (!rows.length) fail(`No recipe "${o.slug}" in this household.`);
  console.log(`Linked ${o.slug} to its original in your Cookidoo.`);
}

/** "Start fresh" requests (Settings) still waiting for Claude's My Week entries to be removed, with those entries. */
async function freshPending() {
  const householdId = arg('household') ?? fail('--household is required');
  const rows = must<{ id: string; my_week: unknown }[]>(await db.from('fresh_starts').select('id, my_week')
    .eq('household_id', householdId).eq('cookidoo_status', 'requested').order('requested_at'), 'Reading start-fresh requests');
  console.log(JSON.stringify(rows.map((r) => ({ id: r.id, myWeek: r.my_week }))));
}

/** Marks a start-fresh request's My Week clean-up as done or failed. */
async function freshDone() {
  const id = arg('id') ?? fail('--id is required');
  const status = arg('status');
  if (status !== 'done' && status !== 'failed') fail('--status must be done or failed');
  must(await db.from('fresh_starts').update({ cookidoo_status: status }).eq('id', id), 'Closing the request');
  console.log(`My Week for start-fresh ${id}: ${status}.`);
}


type Send = { id: string; household_id: string; recipe_id: string; portions: number; status: string; started_at: string | null };
const SEND_COLS = 'id, household_id, recipe_id, portions, status, started_at';

async function sendPending() {
  const householdId = arg('household') ?? fail('--household is required');
  const rows = must<Send[]>(await db.from('cookidoo_sends').select(SEND_COLS).eq('household_id', householdId)
    .in('status', ['requested', 'filling']).order('requested_at'), 'Reading sends');
  const waiting = [];
  for (const r of rows) {
    if (r.status === 'filling') {
      if (r.started_at && Date.now() - Date.parse(r.started_at) > STALE_MS) {
        must(await db.from('cookidoo_sends').update({ status: 'failed', summary: 'Stopped part-way (the Mac may have slept). Tap Send to Cookidoo again.', finished_at: new Date().toISOString() })
          .eq('id', r.id).eq('status', 'filling'), 'Closing a stalled send');
      }
      continue;
    }
    waiting.push({ id: r.id, recipeId: r.recipe_id, portions: r.portions });
  }
  console.log(JSON.stringify(waiting));
}

async function sendClaim() {
  const id = arg('send') ?? fail('--send is required');
  const rows = must<{ id: string }[]>(await db.from('cookidoo_sends').update({ status: 'filling', started_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'requested').select('id'), 'Claiming the send');
  if (!rows.length) fail('That send is already under way or finished.');
  console.log(`Send ${id} claimed.`);
}

async function sendPlanCmd() {
  const id = arg('send') ?? fail('--send is required');
  const send = must<Send | null>(await db.from('cookidoo_sends').select(SEND_COLS).eq('id', id).maybeSingle(), 'Reading the send') ?? fail('No such send.');
  const r = (await loadRecipes([send.recipe_id])).get(send.recipe_id);
  if (!r || r.household_id !== send.household_id) fail('That recipe is not in this household.');
  if (!('cookidoo_copies' in r!)) fail('Run supabase/migrations/0029_cookidoo_copies.sql in the Supabase SQL Editor first.');
  const p = sendPlan(r!, send.portions);
  if (!('refused' in p) && !p.why && r!.cookidoo_status === 'outdated') {
    must(await db.from('recipes').update({ cookidoo_status: 'sent' }).eq('id', r!.id), 'Marking an unchanged recipe up to date');
  }
  const photo = 'refused' in p || !p.why ? null : await photoFile(r!.id, p.text.photo);
  console.log(JSON.stringify({ send: { id: send.id, household: send.household_id, status: send.status }, recipeId: r!.id, title: r!.title, ...p, photoFile: photo }, null, 2));
}

async function sendFinish() {
  const f = read(parseCookidooFinish, await stdin());
  const rows = must<{ id: string }[]>(await db.from('cookidoo_sends')
    .update({ status: f.status, summary: f.summary?.slice(0, 500) ?? null, finished_at: new Date().toISOString() })
    .eq('id', f.run).eq('status', 'filling').select('id'), 'Closing the send');
  if (!rows.length) fail('That send is not under way: nothing to finish.');
  console.log(`Send ${f.run} marked ${f.status}.`);
}

const commands: Record<string, () => Promise<void>> = { pending, claim, plan, 'record-recipe': recordRecipe, 'record-day': recordDay, finish, 'record-own': recordOwn, 'fresh-pending': freshPending, 'fresh-done': freshDone,
  'send-pending': sendPending, 'send-claim': sendClaim, 'send-plan': sendPlanCmd, 'send-finish': sendFinish };
await (commands[command] ?? (() => fail('Use: pending | claim | plan | record-recipe | record-day | finish | record-own | fresh-pending | fresh-done | send-pending | send-claim | send-plan | send-finish')))();
