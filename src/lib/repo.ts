import { getSupabase } from './supabase';
import { deviceKv } from './offline/kv';
import { withOffline } from './offline/offline';
import { validateSettings } from './household';
import { recipeSavePayload } from './recipeEdit';
import type { RoastChoice } from './roastModel';
import { slugify } from './mealPhotos';
import { quickNutrition } from '../../supabase/functions/_shared/quickNutrition.ts';
import type { AdhocItem, AdhocMeal, PrepPhoto,
  BasketRun, SainsburyOrder, Equipment, FreshStart, PantryEntry, PreparedItem, RecipeImport, Household, HouseRule, MealSlot, Member, PlanWeek, Product, QuickItem, Recipe, RecipeDetail, RecipeIngredient, RecipeStep,
  Settings, Staple, StapleStatus, WeekPattern, WeeklyBasic, CookidooRun, RecipeEdit, RecipeRework, WeekPlanRequest, PrepAhead, SlotVersion, Partners, WeekSnack, CookidooSend } from './types';
import { CANCELLED } from './types';
import type { PlanChoices } from '../../supabase/functions/_shared/planChoices.ts';
import { COPY_UP_TO, SMALL_EDGE, smallPath } from './photos';
import { resizeImage } from './image';

const madeCopies = new Set<string>();

type Result<T> = { data: T | null; error: { message: string } | null };

/** Why an Edge Function call failed: the function's own reason when it replied with one, otherwise what went wrong
 *  on the way (no connection, or the call timed out), never a crash while reading a reply that isn't there. */
async function functionError(error: { message: string; context?: unknown }): Promise<string> {
  const c = error.context;
  if (c && typeof (c as Response).json === 'function') {
    const detail = await (c as Response).json().then((b: { error?: string }) => b?.error).catch(() => null);
    if (detail) return detail;
  }
  const cause = c instanceof Error ? c.message : null;
  return cause && cause !== error.message ? `${error.message} (${cause})` : error.message;
}

function must<T>({ data, error }: Result<T>): T {
  if (error) throw new Error(error.message);
  return data as T;
}

const db = () => getSupabase();

const toRecipe = (r: Recipe): Recipe => ({
  ...r,
  base_portions: Number(r.base_portions),
  salt_per_portion_g: r.salt_per_portion_g === null ? null : Number(r.salt_per_portion_g),
});

/** A machine's photos, from its capabilities (older rows kept a single `photo`). */
const kitPhotos = (c: Record<string, unknown> | null | undefined): string[] =>
  Array.isArray(c?.photos) ? (c!.photos as unknown[]).filter((p): p is string => typeof p === 'string') : typeof c?.photo === 'string' ? [c.photo] : [];

const rawRepo = {
  async getHousehold(householdId: string): Promise<Household> {
    return must(await db().from('households').select('id, name, invite_code').eq('id', householdId).single());
  },

  /** Leaves the current household for the one with this code. Returns null when no household has the code. */
  async joinHousehold(code: string): Promise<string | null> {
    const { data, error } = await getSupabase().rpc('join_household', { p_code: code });
    if (error) throw new Error(error.message);
    return (data as string | null) ?? null;
  },

  async listMembers(householdId: string): Promise<Member[]> {
    const rows = must<Member[]>(await db().from('members').select('*').eq('household_id', householdId).order('kind').order('name'));
    return rows.map((m) => ({ ...m, portion_weight: Number(m.portion_weight) }));
  },
  async saveMember(member: Omit<Member, 'id'> & { id?: string }): Promise<Member> {
    return must(await db().from('members').upsert(member).select().single());
  },
  async deleteMember(id: string): Promise<void> {
    must(await db().from('members').delete().eq('id', id));
  },

  async getWeekPattern(): Promise<WeekPattern[]> {
    // RLS limits rows to members of the signed-in user's household.
    return must(await db().from('member_week_pattern').select('member_id, weekday, office'));
  },
  async setOffice(memberId: string, weekday: number, office: boolean): Promise<void> {
    must(await db().from('member_week_pattern').upsert({ member_id: memberId, weekday, office }));
  },

  async getSettings(householdId: string): Promise<Settings> {
    const row = must<{ data: unknown } | null>(await db().from('settings').select('data').eq('household_id', householdId).maybeSingle());
    return validateSettings(row?.data);
  },
  /** Saves settings. The meal partners are kept as the database has them (approving a week adds Claude's there), so a
   *  screen with an older copy can't drop them; they're changed with saveMealPartners. */
  async saveSettings(householdId: string, settings: Settings): Promise<void> {
    const row = must<{ data: Record<string, unknown> } | null>(await db().from('settings').select('data').eq('household_id', householdId).maybeSingle());
    must(await db().from('settings').upsert({ household_id: householdId, data: { ...settings, meal_partners: row?.data?.meal_partners ?? {} } }));
  },
  /** Each person's meal partners, over the latest settings. */
  async saveMealPartners(householdId: string, partners: Partners): Promise<void> {
    const row = must<{ data: Record<string, unknown> } | null>(await db().from('settings').select('data').eq('household_id', householdId).maybeSingle());
    must(await db().from('settings').upsert({ household_id: householdId, data: { ...(row?.data ?? {}), meal_partners: partners } }));
  },

  async listRules(householdId: string): Promise<HouseRule[]> {
    return must(await db().from('house_rules').select('*').eq('household_id', householdId).order('kind').order('match'));
  },
  async saveRule(rule: Omit<HouseRule, 'id'> & { id?: string }): Promise<HouseRule> {
    return must(await db().from('house_rules').upsert(rule).select().single());
  },
  async deleteRule(id: string): Promise<void> {
    must(await db().from('house_rules').delete().eq('id', id));
  },

  async listEquipment(householdId: string): Promise<Equipment[]> {
    const rows = must<(Equipment & { capabilities?: { photo?: unknown; photos?: unknown } | null })[]>(
      await db().from('equipment').select('id, household_id, code, name, capabilities').eq('household_id', householdId).order('name'));
    return rows.map(({ capabilities, ...e }) => {
      const photos = kitPhotos(capabilities);
      return { ...e, photos, photo: photos[0] ?? null };
    });
  },
  /** The household's chopping photos (none before migration 0016 runs). */
  async listPrepPhotos(householdId: string): Promise<PrepPhoto[]> {
    const { data, error } = await db().from('prep_photos').select('key, label, path, source').eq('household_id', householdId);
    return error ? [] : (data as PrepPhoto[]);
  },
  /** Makes (or finds) the chopping photo for an ingredient cut the way the recipe says (about 3p, once). */
  async generatePrepPhoto(householdId: string, name: string, note: string | null, replace = false, hint?: string, icon = false): Promise<string> {
    const { data, error } = await getSupabase().functions.invoke('generate-prep-photo', { body: { householdId, name, note, replace, hint, ...(icon ? { icon: true } : {}) } });
    if (error) {
      throw new Error(await functionError(error));
    }
    return (data as { path: string }).path;
  },
  /** Your own photo for a chopping cut, used wherever that cut comes up. */
  async uploadPrepPhoto(householdId: string, key: string, label: string, photo: Blob): Promise<string> {
    const path = `${householdId}/prep/own-${key.replace(/[^a-z0-9]+/g, '-').slice(0, 60)}-${Date.now()}.jpg`;
    const { error } = await getSupabase().storage.from('recipe-images').upload(path, photo, { upsert: true, contentType: 'image/jpeg' });
    if (error) throw new Error(error.message);
    must(await db().from('prep_photos').upsert({ household_id: householdId, key, label, path, source: 'own' }, { onConflict: 'household_id,key' }));
    return path;
  },
  /** Adds a photo of a machine (any picture from Photos or Files; up to 3), kept in the machine's capabilities. */
  async uploadEquipmentPhoto(householdId: string, item: Equipment, photo: Blob): Promise<string> {
    const path = `${householdId}/kit/${item.code}-${Date.now()}.jpg`;
    const { error } = await getSupabase().storage.from('recipe-images').upload(path, photo, { upsert: true, contentType: 'image/jpeg' });
    if (error) throw new Error(error.message);
    const current = must<{ capabilities: Record<string, unknown> | null }>(await db().from('equipment').select('capabilities').eq('id', item.id).single());
    const photos = [...kitPhotos(current.capabilities), path].slice(-3);
    must(await db().from('equipment').update({ capabilities: { ...(current.capabilities ?? {}), photos, photo: photos[0] } }).eq('id', item.id));
    return path;
  },
  async removeEquipmentPhoto(item: Equipment, path: string): Promise<void> {
    const current = must<{ capabilities: Record<string, unknown> | null }>(await db().from('equipment').select('capabilities').eq('id', item.id).single());
    const photos = kitPhotos(current.capabilities).filter((p) => p !== path);
    must(await db().from('equipment').update({ capabilities: { ...(current.capabilities ?? {}), photos, photo: photos[0] ?? null } }).eq('id', item.id));
  },
  async saveEquipment(item: Omit<Equipment, 'id'> & { id?: string }): Promise<Equipment> {
    return must(await db().from('equipment').upsert(item).select('id, household_id, code, name').single());
  },
  async deleteEquipment(id: string): Promise<void> {
    must(await db().from('equipment').delete().eq('id', id));
  },

  async listStaples(householdId: string): Promise<Staple[]> {
    type Row = { id: string; ingredient_id: string; staple_status: StapleStatus; ingredients: { name: string } | { name: string }[] };
    const rows = must<Row[]>(
      await db().from('pantry_items').select('id, ingredient_id, staple_status, ingredients(name)')
        .eq('household_id', householdId).not('staple_status', 'is', null),
    );
    // Many-to-one embeds arrive as an object; untyped clients declare them as arrays.
    const nameOf = (i: Row['ingredients']) => (Array.isArray(i) ? i[0]?.name : i?.name) ?? '';
    return rows
      .map((r) => ({ id: r.id, ingredient_id: r.ingredient_id, name: nameOf(r.ingredients), status: r.staple_status }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
  async setStaple(pantryItemId: string, status: StapleStatus): Promise<void> {
    must(await db().from('pantry_items').update({ staple_status: status }).eq('id', pantryItemId));
  },
  async addStaple(householdId: string, name: string): Promise<Staple> {
    const ing = must<{ id: string; name: string }>(
      await db().from('ingredients').upsert({ household_id: householdId, name: name.trim(), is_staple: true }, { onConflict: 'household_id,name' })
        .select('id, name').single(),
    );
    // Already tracked: return it rather than adding a second tile.
    const existing = must<{ id: string; staple_status: StapleStatus } | null>(
      await db().from('pantry_items').select('id, staple_status').eq('household_id', householdId)
        .eq('ingredient_id', ing.id).not('staple_status', 'is', null).maybeSingle(),
    );
    if (existing) return { id: existing.id, ingredient_id: ing.id, name: ing.name, status: existing.staple_status };
    const item = must<{ id: string }>(
      await db().from('pantry_items').insert({ household_id: householdId, ingredient_id: ing.id, staple_status: 'have' }).select('id').single(),
    );
    return { id: item.id, ingredient_id: ing.id, name: ing.name, status: 'have' };
  },

  async listRecipes(householdId: string): Promise<Recipe[]> {
    const rows = must<Recipe[]>(await db().from('recipes').select('*')
      .eq('household_id', householdId).neq('status', 'archived').order('title'));
    return rows.map(toRecipe);
  },

  /** Every active recipe's ingredient names, by recipe id (Easy tonight on the Recipes tab). */
  async listIngredientNames(householdId: string): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (let from = 0; ; from += 1000) {
      const rows = must<{ recipe_id: string; name: string }[]>(await db().from('recipe_ingredients').select('recipe_id, name, recipes!inner(household_id)')
        .eq('recipes.household_id', householdId).order('id').range(from, from + 999));
      for (const r of rows) (out[r.recipe_id] ??= []).push(r.name);
      if (rows.length < 1000) return out;
    }
  },

  /** A recipe with its ingredients and steps, or null when it isn't in the household's library. */
  async getRecipe(id: string): Promise<RecipeDetail | null> {
    const recipe = must<Recipe | null>(await db().from('recipes').select('*').eq('id', id).maybeSingle());
    if (!recipe) return null;
    const [ingredients, steps] = await Promise.all([
      db().from('recipe_ingredients').select('id, position, group_name, name, qty, unit, note, qty_approx').eq('recipe_id', id).order('position'),
      db().from('recipe_steps').select('id, phase, position, at_minute, title, body, machine, settings, timer_minutes, image_path, image_source, photo_hint')
        .eq('recipe_id', id).order('phase').order('position'),
    ]);
    return {
      ...toRecipe(recipe),
      ingredients: must<RecipeIngredient[]>(ingredients).map((i) => ({ ...i, qty: i.qty === null ? null : Number(i.qty) })),
      steps: must<RecipeStep[]>(steps),
    };
  },

  async getWeek(householdId: string, weekStart: string): Promise<{ week: PlanWeek | null; slots: MealSlot[]; snacks: WeekSnack[] }> {
    const week = must<PlanWeek | null>(await db().from('plan_weeks').select('*').eq('household_id', householdId).eq('week_start', weekStart).maybeSingle());
    if (!week) return { week: null, slots: [], snacks: [] };
    const [slots, snacks] = await Promise.all([
      db().from('meal_slots').select('*').eq('plan_week_id', week.id).order('date'),
      // The week's snack list (none before migration 0031).
      db().from('week_snacks').select('id, recipe_id, make_date, batches, added_by').eq('plan_week_id', week.id),
    ]);
    return {
      week, slots: must<MealSlot[]>(slots).map((s) => ({ ...s, portions: s.portions === null ? null : Number(s.portions) })),
      snacks: snacks.error ? [] : ((snacks.data ?? []) as WeekSnack[]).map((x) => ({ ...x, batches: Number(x.batches) })),
    };
  },

  /** Puts a snack on the week's list, made (or, quick, bought) on `make_date`. */
  async addWeekSnack(weekId: string, snack: { recipe_id: string; make_date: string; batches: number }): Promise<WeekSnack> {
    const saved = must<WeekSnack>(await db().from('week_snacks').insert({ ...snack, plan_week_id: weekId, added_by: 'household' })
      .select('id, recipe_id, make_date, batches, added_by').single());
    return { ...saved, batches: Number(saved.batches) };
  },
  async removeWeekSnack(id: string): Promise<void> {
    must(await db().from('week_snacks').delete().eq('id', id));
  },
  /** How many batches of a snack are made, on each of its days (it becomes the household's, so a replan keeps it). */
  async setWeekSnackBatches(ids: string[], batches: number): Promise<void> {
    if (ids.length) must(await db().from('week_snacks').update({ batches, added_by: 'household' }).in('id', ids));
  },
  /** A quick snack: a snack recipe with one portion's items, no steps and no photo; its nutrition from the food table
   *  (or left for Claude when an item isn't in it). */
  async addQuickSnack(householdId: string, q: { title: string; items: { name: string; qty: number | null; unit: string }[]; toddler_ok: boolean }): Promise<Recipe> {
    const title = q.title.trim();
    let slug = slugify(title);
    if (must<{ id: string } | null>(await db().from('recipes').select('id').eq('household_id', householdId).eq('slug', slug).maybeSingle())) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    const recipe = toRecipe(must<Recipe>(await db().from('recipes').insert({
      household_id: householdId, slug, title, kind: 'snack', quick: true, source: 'own_doc', base_portions: 1, keeps_days: 1, status: 'active',
      toddler_ok: q.toddler_ok, finish_minutes: 0, prep_minutes: 0, tags: ['Quick snack'], nutrition: quickNutrition(q.items),
    }).select('*').single()));
    must(await db().rpc('replace_recipe_contents', { p_recipe_id: recipe.id, p_steps: [],
      p_ingredients: q.items.map((it, i) => ({ position: i + 1, group_name: null, name: it.name.trim(), qty: it.qty, unit: it.unit, note: null, qty_approx: false })) }));
    return recipe;
  },
  /** "Can be a snack": how many snacks a batch makes, how long it keeps, and whether it's fine for the toddler. */
  async setSnackOptions(recipeId: string, o: { snack_ok: boolean; snack_portions: number | null; keeps_days: number | null; toddler_ok: boolean }): Promise<void> {
    must(await db().from('recipes').update(o).eq('id', recipeId));
  },

  /** Saves changed slots (matched on week, date and slot). Which My Week entry Claude made is only ever written by
   *  the Cookidoo sync, so it's left out here: a stale copy on screen must never overwrite it. */
  async saveSlots(slots: MealSlot[]): Promise<void> {
    if (!slots.length) return;
    // Tonight's version is only written on its own (the connector, or setSlotVersion), and cleared by the database when the day's
    // recipe changes: a stale copy on screen must never overwrite it either.
    // A dinner's prep ahead is saved on its own (setPrepAhead), so a stale copy here can't undo a change made elsewhere.
    const rows = slots.map(({ id: _id, cookidoo_recipe_id: _c, version: _v, prep_ahead: _p, ...s }) => s);
    must(await db().from('meal_slots').upsert(rows, { onConflict: 'plan_week_id,date,slot' }));
  },

  /** A day's own version of its recipe (Change for this day in Today's hour), or null to go back to the recipe. The
   *  database clears it when the day's recipe changes (migration 0015). */
  async setSlotVersion(slotId: string, version: SlotVersion | null): Promise<void> {
    must(await db().from('meal_slots').update({ version }).eq('id', slotId));
  },

  /** A dinner's prep ahead (Today's hour): done the evening before, on the day, or missed. */
  async setPrepAhead(slotId: string, value: PrepAhead): Promise<void> {
    must(await db().from('meal_slots').update({ prep_ahead: value }).eq('id', slotId));
  },

  async listBasics(householdId: string): Promise<WeeklyBasic[]> {
    const rows = must<WeeklyBasic[]>(await db().from('weekly_basics').select('*').eq('household_id', householdId).order('position'));
    return rows.map((b) => ({ ...b, qty: b.qty === null ? null : Number(b.qty) }));
  },
  async saveBasic(b: WeeklyBasic): Promise<WeeklyBasic> {
    const saved = must<WeeklyBasic>(await db().from('weekly_basics').upsert(b).select().single());
    return { ...saved, qty: saved.qty === null ? null : Number(saved.qty) };
  },
  async deleteBasic(id: string): Promise<void> {
    must(await db().from('weekly_basics').delete().eq('id', id));
  },

  /** The ad-hoc plan: its meals, the items added by hand, and what's ticked on its shop. */
  async listAdhoc(householdId: string): Promise<{ meals: AdhocMeal[]; items: AdhocItem[]; ticks: Map<string, boolean> }> {
    const [meals, items, ticks] = await Promise.all([
      db().from('adhoc_meals').select('*').eq('household_id', householdId).order('created_at'),
      db().from('adhoc_items').select('*').eq('household_id', householdId).order('created_at'),
      db().from('adhoc_ticks').select('item_key, ticked').eq('household_id', householdId),
    ]);
    return {
      meals: must<AdhocMeal[]>(meals).map((m) => ({ ...m, portions: Number(m.portions) })),
      items: must<AdhocItem[]>(items),
      ticks: new Map(must<{ item_key: string; ticked: boolean }[]>(ticks).map((t) => [t.item_key, t.ticked])),
    };
  },
  async addAdhocMeal(householdId: string, recipeId: string, meal: 'lunch' | 'dinner', portions: number): Promise<AdhocMeal> {
    const m = must<AdhocMeal>(await db().from('adhoc_meals').insert({ household_id: householdId, recipe_id: recipeId, meal, portions }).select().single());
    return { ...m, portions: Number(m.portions) };
  },
  async removeAdhocMeal(id: string): Promise<void> {
    must(await db().from('adhoc_meals').delete().eq('id', id));
  },
  async addAdhocItem(householdId: string, name: string): Promise<AdhocItem> {
    return must(await db().from('adhoc_items').insert({ household_id: householdId, name }).select().single());
  },
  async removeAdhocItem(id: string): Promise<void> {
    must(await db().from('adhoc_items').delete().eq('id', id));
  },
  async setAdhocTick(householdId: string, itemKey: string, ticked: boolean): Promise<void> {
    must(await db().from('adhoc_ticks').upsert({ household_id: householdId, item_key: itemKey, ticked }));
  },
  /** Clears the ad-hoc plan: its meals, items and ticks (the Spar list and the week's shop are left alone). */
  async clearAdhoc(householdId: string): Promise<void> {
    for (const t of ['adhoc_meals', 'adhoc_items', 'adhoc_ticks']) must(await db().from(t).delete().eq('household_id', householdId));
  },

  async listQuick(householdId: string): Promise<QuickItem[]> {
    return must(await db().from('quick_shop_items').select('*').eq('household_id', householdId).order('created_at'));
  },
  async addQuick(householdId: string, name: string, note: string | null = null): Promise<QuickItem> {
    return must(await db().from('quick_shop_items').insert({ household_id: householdId, name, note }).select().single());
  },
  async setQuickDone(id: string, done: boolean): Promise<void> {
    must(await db().from('quick_shop_items').update({ done }).eq('id', id));
  },
  async clearQuickDone(householdId: string): Promise<void> {
    must(await db().from('quick_shop_items').delete().eq('household_id', householdId).eq('done', true));
  },

  /** The week's Sainsbury's orders, newest first, as Claude recorded them from the emails. */
  async listOrders(weekId: string): Promise<SainsburyOrder[]> {
    return must<SainsburyOrder[]>(await db().from('sainsbury_orders').select('*').eq('plan_week_id', weekId).order('updated_at', { ascending: false }))
      .map((o) => ({ ...o, total: o.total === null ? null : Number(o.total) }));
  },
  async getRuns(weekId: string): Promise<BasketRun[]> {
    return must(await db().from('basket_runs').select('*').eq('plan_week_id', weekId));
  },
  /** Marks a delivery's list as ready for Claude to fill the Sainsbury's basket (again, if it was done before).
   *  With emptyFirst, Claude empties the trolley before filling it. */
  async requestRun(weekId: string, delivery: 'sun' | 'tue', emptyFirst = true): Promise<BasketRun> {
    return must(await db().from('basket_runs').upsert(
      { plan_week_id: weekId, delivery, status: 'requested', empty_first: emptyFirst, requested_at: new Date().toISOString(), finished_at: null, summary: null },
      { onConflict: 'plan_week_id,delivery' },
    ).select().single());
  },
  async listProducts(householdId: string): Promise<Product[]> {
    return must(await db().from('products').select('*').eq('household_id', householdId));
  },

  async getTicks(weekId: string): Promise<{ delivery: 'sun' | 'tue'; item_key: string; ticked: boolean }[]> {
    return must(await db().from('shopping_ticks').select('delivery, item_key, ticked').eq('plan_week_id', weekId));
  },

  async setTick(weekId: string, delivery: 'sun' | 'tue', itemKey: string, ticked: boolean): Promise<void> {
    must(await db().from('shopping_ticks').upsert(
      { plan_week_id: weekId, delivery, item_key: itemKey, ticked }, { onConflict: 'plan_week_id,delivery,item_key' },
    ));
  },

  async approveWeek(weekId: string): Promise<void> {
    must(await db().rpc('approve_week', { p_week: weekId }));
  },

  /** Makes an approved week a draft again, to change or replan it (approving again re-syncs Cookidoo). */
  async unapproveWeek(weekId: string): Promise<void> {
    must(await db().from('plan_weeks').update({ status: 'draft', approved_at: null }).eq('id', weekId));
  },

  /** Asks the propose-week function for a menu now, instead of waiting for Friday 7pm. */
  async proposeNow(weekStart: string): Promise<string> {
    const { data, error } = await getSupabase().functions.invoke('propose-week', { body: { weekStart } });
    if (error) {
      throw new Error(await functionError(error));
    }
    return (data as { result: string }).result;
  },

  /** The latest "Plan with Claude" request for a week, or null. */
  async getWeekPlanRequest(householdId: string, weekStart: string): Promise<WeekPlanRequest | null> {
    return must<WeekPlanRequest | null>(await db().from('week_plan_requests').select('id, household_id, week_start, note, status, replace, requested_at, summary')
      .eq('household_id', householdId).eq('week_start', weekStart).order('requested_at', { ascending: false }).limit(1).maybeSingle());
  },

  /** Starts planning a week with Claude: the request carries the note and the choices from the Plan with Claude screen,
   *  and `replace` lets it replace the week's draft. An earlier request still open for the week (abandoned in the Claude
   *  app) is cancelled first, so the choices just made are the ones Claude reads. */
  async requestWeekPlan(householdId: string, weekStart: string, note: string | null, replace = false, choices: PlanChoices | null = null): Promise<WeekPlanRequest> {
    const cols = 'id, household_id, week_start, note, status, replace, requested_at, summary, choices';
    const insert = () => db().from('week_plan_requests').insert({ household_id: householdId, week_start: weekStart, note, replace, ...(choices ? { choices } : {}) })
      .select(cols).single();
    let made = await insert();
    if (made.error?.code === '23505') {
      must(await db().from('week_plan_requests').update({ status: 'failed', summary: CANCELLED, finished_at: new Date().toISOString() })
        .eq('household_id', householdId).eq('week_start', weekStart).in('status', ['requested', 'planning']));
      made = await insert();
    }
    return must<WeekPlanRequest>(made);
  },

  /** Plan with Claude's "Make this week's changes my usual": the settings, then each office day that changed. */
  async saveUsualWeek(householdId: string, settings: Settings, office: { memberId: string; weekday: number; office: boolean }[]): Promise<void> {
    await this.saveSettings(householdId, settings);
    for (const o of office) await this.setOffice(o.memberId, o.weekday, o.office);
  },

  /** Cancels an open "Plan with Claude" request (the Mac's save then refuses it). */
  async cancelWeekPlan(id: string): Promise<void> {
    must(await db().from('week_plan_requests').update({ status: 'failed', summary: CANCELLED, finished_at: new Date().toISOString() })
      .eq('id', id).in('status', ['requested', 'planning']));
  },

  /** Recipes cooked for dinner in the 14 days before a week, so the planner can avoid repeats. */
  async recentDinnerIds(householdId: string, weekStart: string): Promise<string[]> {
    const from = new Date(`${weekStart}T00:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 14);
    const weeks = must<{ id: string }[]>(await db().from('plan_weeks').select('id').eq('household_id', householdId)
      .gte('week_start', from.toISOString().slice(0, 10)).lt('week_start', weekStart));
    if (!weeks.length) return [];
    const rows = must<{ recipe_id: string | null }[]>(await db().from('meal_slots').select('recipe_id')
      .in('plan_week_id', weeks.map((w) => w.id)).eq('slot', 'dinner').eq('mode', 'cook'));
    return rows.map((r) => r.recipe_id).filter((x): x is string => !!x);
  },

  /** Asks the generate-hero Edge Function for a new photo (about $0.034 each). Returns the new image path. */
  async generateHero(recipeId: string): Promise<string> {
    const { data, error } = await getSupabase().functions.invoke('generate-hero', { body: { recipeId } });
    if (error) {
      throw new Error(await functionError(error));
    }
    return (data as { path: string }).path;
  },

  /** Saves "Have it again?" for a recipe; null clears it (Undo). */
  async rateRecipe(recipeId: string, rating: 'up' | 'down' | null): Promise<void> {
    must(await db().from('recipes').update({ rating, rated_at: rating ? new Date().toISOString() : null }).eq('id', recipeId));
  },

  /** Asks the generate-step-photo Edge Function for one step's photo. Returns the new image path. */
  async generateStepPhoto(recipeId: string, stepId: string, replace = false, asked = false,
    opts: { hint?: string; replaceOwn?: boolean } = {}): Promise<string> {
    const { data, error } = await getSupabase().functions.invoke('generate-step-photo', { body: { recipeId, stepId, replace, asked, ...opts } });
    if (error) {
      throw new Error(await functionError(error));
    }
    return (data as { path: string }).path;
  },

  /** Asks Claude to sync this week to Cookidoo again (e.g. after it couldn't). */
  async requestCookidooSync(weekId: string): Promise<void> {
    must(await db().rpc('request_cookidoo_sync', { p_week: weekId }));
  },

  /** This week's Cookidoo sync, or null before the week is approved. */
  async getCookidooRun(weekId: string): Promise<CookidooRun | null> {
    return must<CookidooRun | null>(await db().from('cookidoo_runs').select('*').eq('plan_week_id', weekId).maybeSingle());
  },

  /** Asks Claude (on the owner's Mac) to make this recipe in Cookidoo at these portions. One waits at a time per recipe:
   *  asking again while one waits changes nothing. */
  async requestCookidooSend(householdId: string, recipeId: string, portions: number): Promise<void> {
    const { error } = await db().from('cookidoo_sends').insert({ household_id: householdId, recipe_id: recipeId, portions });
    if (error && error.code !== '23505') throw error;
  },

  /** The latest Send to Cookidoo for this recipe, or null if it's never been sent on its own. */
  async getCookidooSend(recipeId: string): Promise<CookidooSend | null> {
    return must<CookidooSend | null>(await db().from('cookidoo_sends').select('*').eq('recipe_id', recipeId)
      .order('requested_at', { ascending: false }).limit(1).maybeSingle());
  },

  /** The recipe behind a breakfast or lunch you added (found by its name's slug, or created as a small component). */
  async addMealRecipe(householdId: string, name: string, tag: 'Breakfast' | 'Lunch'): Promise<Recipe> {
    const slug = slugify(name);
    const existing = must<Recipe | null>(await db().from('recipes').select('*').eq('household_id', householdId).eq('slug', slug).maybeSingle());
    if (existing) return toRecipe(existing);
    return toRecipe(must<Recipe>(await db().from('recipes').insert({
      household_id: householdId, slug, title: name, kind: 'component', source: 'own_doc', base_portions: 2, tags: [tag],
      status: 'active', toddler_ok: true, finish_minutes: 10,
    }).select('*').single()));
  },

  /** Puts a roast on a day's dinner (the week must already be planned): the main part's photo and title, the
   *  chosen people as portions, and the whole choice for the shopping list. */
  async addRoast(householdId: string, date: string, choice: RoastChoice, mainRecipeId: string): Promise<void> {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    const { week, slots } = await this.getWeek(householdId, d.toISOString().slice(0, 10));
    if (!week) throw new Error('no_week');
    // A day the week doesn't plan (Sunday of a 5-day week) gets a dinner just for the roast.
    const dinner: MealSlot = slots.find((s) => s.date === date && s.slot === 'dinner') ?? {
      plan_week_id: week.id, date, slot: 'dinner', recipe_id: null, mode: 'cook', portions: null, guests: 0, locked: true, reason: null, source_date: null,
    } as MealSlot;
    await this.saveSlots([{ ...dinner, recipe_id: mainRecipeId, mode: 'cook', portions: choice.people, guests: 0, locked: true,
      reason: `${choice.occasion === 'christmas' ? 'Christmas dinner' : 'Sunday roast'} · ${(choice.mains ?? [choice.main]).join(' & ')} · ${choice.people} people · ${choice.serve}`, roast: choice, batch: null }]);
  },

  /** Start fresh: clears the plans and Spar list now and leaves the trolley and My Week for the Mac's tasks. */
  async startFresh(householdId: string): Promise<string> {
    return must<string>(await db().rpc('start_fresh', { p_household: householdId }));
  },
  async getFreshStart(householdId: string): Promise<FreshStart | null> {
    return must<FreshStart | null>(await db().from('fresh_starts').select('*').eq('household_id', householdId).order('requested_at', { ascending: false }).limit(1).maybeSingle());
  },

  /** What's in the freezer (and cooked things in the fridge), soonest use-by first. */
  async listPrepared(householdId: string): Promise<PreparedItem[]> {
    return must(await db().from('prepared_items').select('*').eq('household_id', householdId).gt('portions', 0).order('use_by', { ascending: true, nullsFirst: false }));
  },
  async addPrepared(householdId: string, item: Omit<PreparedItem, 'id' | 'household_id'>): Promise<PreparedItem> {
    return must(await db().from('prepared_items').insert({ household_id: householdId, ...item }).select().single());
  },
  /** Sets how many portions are left; 0 removes it. */
  async setPreparedPortions(id: string, portions: number): Promise<void> {
    if (portions <= 0) must(await db().from('prepared_items').delete().eq('id', id));
    else must(await db().from('prepared_items').update({ portions }).eq('id', id));
  },
  /** The fridge and cupboard: staples (have / low / out) and things you've added. */
  async listPantry(householdId: string): Promise<PantryEntry[]> {
    type Row = { id: string; staple_status: StapleStatus | null; qty: number | null; unit: string | null; location: string; ingredients: { name: string } | { name: string }[] };
    const rows = must<Row[]>(await db().from('pantry_items').select('id, staple_status, qty, unit, location, ingredients(name)')
      .eq('household_id', householdId).neq('location', 'freezer'));
    const nameOf = (i: Row['ingredients']) => (Array.isArray(i) ? i[0]?.name : i?.name) ?? '';
    return rows.map((r) => ({
      id: r.id, name: nameOf(r.ingredients), location: r.location === 'fridge' ? 'fridge' as const : 'cupboard' as const,
      qty: r.qty === null ? null : Number(r.qty), unit: r.unit, staple: r.staple_status,
    })).sort((a, b) => a.name.localeCompare(b.name));
  },
  async addPantryItem(householdId: string, name: string, location: 'fridge' | 'cupboard', qty: number | null = null, unit: string | null = null): Promise<PantryEntry> {
    const ing = must<{ id: string; name: string }>(
      await db().from('ingredients').upsert({ household_id: householdId, name: name.trim() }, { onConflict: 'household_id,name' }).select('id, name').single());
    const row = must<{ id: string }>(await db().from('pantry_items').insert({ household_id: householdId, ingredient_id: ing.id, qty, unit, location }).select('id').single());
    return { id: row.id, name: ing.name, location, qty, unit, staple: null };
  },
  async removePantryItem(id: string): Promise<void> {
    must(await db().from('pantry_items').delete().eq('id', id));
  },

  /** Whether a dinner reheats well (and so also makes the next day's lunch). */
  async setReheatsWell(recipeId: string, value: boolean): Promise<void> {
    must(await db().from('recipes').update({ reheats_well: value }).eq('id', recipeId));
  },

  /** Saves an edited recipe in one transaction (see recipeSavePayload). Each step keeps its photo. */
  async saveRecipe(original: RecipeDetail, fields: RecipeEdit, ingredients: RecipeIngredient[], steps: RecipeStep[]): Promise<void> {
    const p = recipeSavePayload(original, fields, ingredients, steps);
    must(await db().rpc('save_recipe', { p_recipe_id: original.id, p_fields: p.fields, p_ingredients: p.ingredients, p_steps: p.steps }));
  },

  /** The latest "Rework with Claude" request for a recipe, unless dismissed. */
  async getRework(recipeId: string): Promise<RecipeRework | null> {
    return must<RecipeRework | null>(await db().from('recipe_reworks').select('*').eq('recipe_id', recipeId).order('requested_at', { ascending: false }).limit(1).maybeSingle());
  },
  async requestRework(householdId: string, recipeId: string, request: string): Promise<RecipeRework> {
    return must(await db().from('recipe_reworks').insert({ household_id: householdId, recipe_id: recipeId, request }).select().single());
  },
  async retryRework(id: string): Promise<void> {
    must(await db().from('recipe_reworks').update({ status: 'requested', requested_at: new Date().toISOString(), started_at: null, finished_at: null, summary: null }).eq('id', id));
  },
  async dismissRework(id: string): Promise<void> {
    must(await db().from('recipe_reworks').delete().eq('id', id));
  },

  /** Recipe links you've pasted, newest first (finished ones stay until dismissed). */
  async listImports(householdId: string): Promise<RecipeImport[]> {
    return must(await db().from('recipe_imports').select('*').eq('household_id', householdId).order('requested_at', { ascending: false }).limit(20));
  },
  /** Asks Claude on the Mac to convert a recipe page for this household. */
  async requestImport(householdId: string, url: string, note: string | null): Promise<RecipeImport> {
    return must(await db().from('recipe_imports').insert({ household_id: householdId, url, note }).select().single());
  },
  async retryImport(id: string): Promise<void> {
    must(await db().from('recipe_imports').update({ status: 'requested', requested_at: new Date().toISOString(), started_at: null, finished_at: null, summary: null }).eq('id', id));
  },
  async dismissImport(id: string): Promise<void> {
    must(await db().from('recipe_imports').delete().eq('id', id));
  },

  /** A photo's address. With a width, a smaller copy (about a tenth of the size), resized by Supabase. */
  /** Every stored photo the household has: recipe photos and step photos (to keep them on the device). */
  async photoPaths(householdId: string): Promise<string[]> {
    const heroes = must<{ hero_image_path: string | null }[]>(await db().from('recipes').select('hero_image_path').eq('household_id', householdId).not('hero_image_path', 'is', null));
    const steps = must<{ image_path: string | null }[]>(await db().from('recipe_steps').select('image_path, recipes!inner(household_id)').eq('recipes.household_id', householdId).not('image_path', 'is', null));
    return [...heroes.map((r) => r.hero_image_path), ...steps.map((s) => s.image_path)].filter((p): p is string => !!p);
  },

  /** A photo's link: its small copy when it shows at a given `width` (up to 1200px), else the photo as stored.
   *  (Supabase's own resizing isn't on for this project; see src/lib/photos.ts.) */
  heroUrl(path: string, width?: number): string {
    const file = width && width <= COPY_UP_TO ? smallPath(path) : path;
    return getSupabase().storage.from('recipe-images').getPublicUrl(file).data.publicUrl;
  },

  /** Makes a photo's small copy from the original, on this device, when it has none yet. Once per photo per visit;
   *  quietly does nothing if it can't (offline, or the copy already exists). */
  async makeSmallCopy(path: string): Promise<void> {
    if (madeCopies.has(path)) return;
    madeCopies.add(path);
    try {
      const res = await fetch(this.heroUrl(path), { mode: 'cors' });
      if (!res.ok) return;
      const small = await resizeImage(await res.blob(), SMALL_EDGE, 0.72);
      await getSupabase().storage.from('recipe-images').upload(smallPath(path), small, { upsert: false, contentType: 'image/jpeg' });
    } catch { /* it loads the original meanwhile */ }
  },

  /** Saves a photo for a step (replacing any earlier one on the card) and returns its storage path. */
  async uploadStepPhoto(householdId: string, stepId: string, photo: Blob): Promise<string> {
    const path = `${householdId}/steps/${stepId}-${Date.now()}.jpg`; // new name each time: no stale cached photo
    const { error } = await getSupabase().storage.from('recipe-images').upload(path, photo, { upsert: true, contentType: 'image/jpeg' });
    if (error) throw new Error(error.message);
    must(await db().from('recipe_steps').update({ image_path: path, image_source: 'own' }).eq('id', stepId));
    return path;
  },
};
export type Repo = typeof rawRepo;

/** Offline: reads keep a copy on this device for when there's no signal, and simple changes made with no signal wait
 *  here and are sent when it's back (src/lib/offline/offline.ts). */
export const offline = withOffline(rawRepo, { kv: deviceKv(), schedule: import.meta.env.MODE !== 'test' });
export const repo: Repo = offline.repo;
