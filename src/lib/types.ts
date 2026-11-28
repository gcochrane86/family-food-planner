import type { Nutrition, Targets } from '../../supabase/functions/_shared/balance.ts';
import type { PlanChoices } from '../../supabase/functions/_shared/planChoices.ts';
import type { SlotVersion } from '../../supabase/functions/_shared/slotVersion.ts';
import type { Eat, Partners } from '../../supabase/functions/_shared/snackEats.ts';
export type { Eat, Partners };
export type { WeekSnack } from '../../supabase/functions/_shared/weekSnacks.ts';
export type { SlotVersion };

export type MemberKind = 'adult' | 'child';

export interface Member {
  id: string;
  household_id: string;
  name: string;
  kind: MemberKind;
  birthdate: string | null;
  portion_weight: number;
  /** Daily targets (per-person macros, migration 0024): calories and grams; missing ones aren't compared. */
  targets?: Targets | null;
}

/** weekday: 0 = Monday … 6 = Sunday */
export interface WeekPattern {
  member_id: string;
  weekday: number;
  office: boolean;
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface DeliverySlot {
  day: Weekday;
  start: string; // "19:00"
  end: string; // "20:00"
}

export interface Settings {
  weekday_dinner_max_min: number;
  default_plan_days: 5 | 7;
  shops_per_week: 1 | 2;
  delivery_slots: DeliverySlot[];
  delivery_pass: boolean;
  use_nectar: boolean;
  adventure: number; // new recipes per week
  /** Your breakfast and home-lunch options, in the order the day sheet shows them. */
  breakfasts: string[];
  lunches: string[];
  /** Your requirements: a protein on a given day (fish on Thursday: the fishmonger's in town). */
  day_rules: DayRule[];
  /** Your requirements: things bought somewhere other than Sainsbury's. */
  other_shops: OtherShop[];
  /** Rules Claude follows when it writes or changes recipes, kept out of the app's screens. */
  private_rules: string[];
  /** Today's hour: when the daily cooking hour starts (HH:MM) and how long it is (30–120 minutes). Optional in the
   *  type for older stored settings; `validateSettings` always fills them. */
  hour_start?: string;
  hour_minutes?: number;
  /** Today's cooking: each day of the week's time for cooking, in minutes (an hour when missing). */
  cooking_minutes?: Partial<Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', number>>;
  /** Breakfasts made the night before, in the hour (the rest are made fresh in the morning). */
  breakfast_ahead?: string[];
  /** How many Thermomixes, and how many TM7 bowls. */
  tm7_machines?: 1 | 2;
  tm7_bowls?: 1 | 2;
  /** Usual week: longer prep days, weekdays 0 = Monday … 6 = Sunday. */
  prep_days?: number[];
  /** Daily balance: estimates per serving for breakfasts and lunches that are names, not recipes. */
  routine_nutrition?: Record<string, Nutrition>;
  /** Each person's meal partners (overnight oats → 2 boiled eggs): routine name → member id → items. */
  meal_partners?: Partners;
}

export interface DayRule { weekday: number; protein: Protein; note: string | null }
/** Another shop: what it's for (ingredient words), its day (only that day's dinners) or any day, and whether it's
 *  only some weeks (then `weeks` lists the weeks you're going). */
export interface OtherShop { name: string; buys: string[]; day: number | null; sometimes: boolean; weeks: string[] }

export type RuleKind = 'substitute' | 'prefer' | 'avoid';

export interface HouseRule {
  id: string;
  household_id: string;
  kind: RuleKind;
  match: string;
  replacement: string | null;
  note: string | null;
}

/** A chopping photo: one ingredient cut one way, on a board (supabase/functions/_shared/prepCut.ts). */
export interface PrepPhoto { key: string; label: string; path: string; source: 'generated' | 'own' }

export interface Equipment {
  id: string;
  household_id: string;
  code: string;
  name: string;
  /** Your photo of the machine (stored path), shown on steps that are only about that machine: the first of `photos`. */
  photo?: string | null;
  /** Up to 3 photos of it; all go to the photo maker as references, so generated photos show your own kit. */
  photos?: string[];
}

export type StapleStatus = 'have' | 'low' | 'out';

/** A cupboard staple: the pantry row plus its ingredient name. */
export interface Staple {
  id: string; // pantry_items.id
  ingredient_id: string;
  name: string;
  status: StapleStatus;
}

export interface Household {
  id: string;
  name: string;
  invite_code: string;
}

// Recipes (Phase 2) ------------------------------------------------------------

export type Phase = 'prep_8pm' | 'finish' | 'reheat';
export type Protein = 'chicken' | 'fish' | 'red_meat' | 'veggie' | 'egg' | 'other';
export type Machine = 'tm7' | 'apo' | 'hy24' | 'meater' | 'hob' | 'oven' | 'kettle';

export interface RecipeIngredient {
  id?: string;
  position: number;
  group_name: string | null;
  name: string;
  qty: number | null;
  unit: string;
  note: string | null;
  qty_approx: boolean;
}

export interface RecipeStep {
  id?: string;
  phase: Phase;
  position: number;
  at_minute: number | null;
  title: string;
  body: string; // **word** is shown in bold
  machine: Machine | null;
  settings: string | null;
  timer_minutes: number | null;
  image_path: string | null;
  image_source: 'own' | 'generated' | null;
  /** Your own one-sentence description of what this step's AI photo should show. */
  photo_hint?: string | null;
  /** A prep step that can't wait until the day's own hour (a long marinade): always done the evening before. */
  needs_night_before?: boolean;
}

export interface Recipe {
  id: string;
  household_id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  kind: 'meal' | 'component' | 'snack';
  /** Per serving: the recipe divided by the number it serves (migration 0023; balance.ts Nutrition). */
  nutrition?: Nutrition | null;
  /** Can also be eaten as a snack, and how many snacks one batch makes (migration 0026). */
  snack_ok?: boolean;
  snack_portions?: number | null;
  /** A quick snack: items and nutrition, no steps; bought, never made. */
  quick?: boolean;
  /** A snack's keeping time in days, from the day it's made. */
  keeps_days?: number | null;
  component_role: 'sauce' | 'protein' | 'veg' | 'carb' | 'bread' | null;
  source: 'hellofresh' | 'own_doc' | 'claude' | 'cookidoo' | 'web';
  protein: Protein | null;
  base_portions: number;
  reheats_well: boolean;
  freezes_well: boolean;
  toddler_ok: boolean;
  toddler_note: string | null;
  salt_per_portion_g: number | null;
  prep_minutes: number;
  finish_minutes: number;
  hands_off_minutes: number;
  tags: string[];
  equipment: string[];
  reheat: string | null;
  hero_image_path: string | null;
  hero_image_source: 'generated' | 'own' | null;
  status: 'draft' | 'active' | 'archived';
  /** "Have it again?" after cooking: 'down' keeps it out of menus; 'up' gets step photos. */
  rating: 'up' | 'down' | null;
  cookidoo_status?: 'none' | 'sent' | 'outdated';
  cookidoo_url?: string | null;
  cookidoo_portions?: number | null;
  /** A Cookidoo recipe's own page in the household's Cookidoo (never edited). */
  cookidoo_own_url?: string | null;
  /** The Created Recipe made for each portion size, keyed by portions. */
  cookidoo_copies?: Record<string, { url: string; hash: string }> | null;
  /** The web page a 'web' recipe was converted from. */
  source_url?: string | null;
  /** The week (its Monday) Claude made this recipe up for while planning it; null for every other recipe. */
  planned_for?: string | null;
  /** The make-ahead part that freezes well, if any (src/lib/batch.ts). */
  batch?: RecipeBatch | null;
  /** A roast part's description (src/lib/roastModel.ts), for the roast builder. */
  roast?: unknown;
}

export interface RecipeDetail extends Recipe {
  ingredients: RecipeIngredient[];
  steps: RecipeStep[];
}

// Planning (Phase 3) ------------------------------------------------------------

export type SlotKind = 'breakfast' | 'lunch' | 'dinner' | 'snack_am' | 'snack_pm' | 'snack';
export type SlotMode = 'cook' | 'reheat' | 'leftovers' | 'out' | 'routine' | 'packed';

export interface PlanWeek {
  id: string;
  household_id: string;
  week_start: string; // YYYY-MM-DD, a Monday
  days: 5 | 7;
  status: 'draft' | 'approved';
  proposed_at: string;
  approved_at: string | null;
  /** Today's cooking: this week's own time for a day, by date, when it differs from the day's setting (migration 0020). */
  cooking_minutes?: Record<string, number> | null;
  planned_by?: 'planner' | 'claude';
  summary?: string | null; // Claude's note on why this week
  /** Plan with Claude: the week's own office days by adult and its longer prep days (migration 0022). */
  office_days?: Record<string, number[]> | null;
  prep_days?: number[] | null;
  /** Meal partners Claude proposed with this draft, kept on approval (migration 0025). */
  new_partners?: Partners | null;
}

/** The summary on a request the household cancelled (not shown as a failure). */
export const CANCELLED = 'Cancelled';

/** "Plan with Claude": a request the scheduled task on the owner's Mac picks up. */
export interface WeekPlanRequest {
  id: string;
  household_id: string;
  week_start: string;
  note: string | null;
  status: 'requested' | 'planning' | 'done' | 'failed';
  replace?: boolean; // Replan: may replace the week's draft
  requested_at: string;
  summary: string | null;
  /** The choices made on the Plan with Claude screen (migration 0022). */
  choices?: PlanChoices | null;
}

export interface MealSlot {
  id?: string;
  plan_week_id?: string;
  date: string;
  slot: SlotKind;
  recipe_id: string | null;
  mode: SlotMode;
  portions: number | null;
  guests: number;
  locked: boolean;
  reason: string | null;
  source_date: string | null;
  routine_choice: string | null;
  cooked_at: string | null;
  portions_verdict: 'not_enough' | 'right' | 'leftovers' | null;
  cookidoo_recipe_id?: string | null;
  /** The portions of the Cookidoo copy put in My Week that day (migration 0029). */
  cookidoo_portions?: number | null;
  /** make a batch / made it / use a frozen portion / checked it's in the freezer */
  batch?: BatchPlan | null;
  /** A dinner planned as a roast: { main, sides, people, serve }. */
  roast?: unknown;
  /** Tonight's version of this day's recipe (Ask Claude), or none. Use `applyVersion`, which ignores a stale one. */
  version?: SlotVersion | null;
  /** A dinner's prep: done in the hour the evening before (ahead), skipped to its own day (on_the_day), or not done
   *  after all (missed). Goes back to ahead when the recipe changes (migration 0018). */
  prep_ahead?: PrepAhead;
}

export type PrepAhead = 'ahead' | 'on_the_day' | 'missed';

// Shopping (Phase 4) -------------------------------------------------------------

export interface WeeklyBasic {
  id?: string;
  household_id: string;
  position: number;
  name: string;
  qty: number | null;
  unit: string;
  approx: boolean;
  delivery: 'sun' | 'tue' | 'split';
}

/** A meal on the ad-hoc plan: bought for, with no day. */
export interface AdhocMeal {
  id: string;
  household_id: string;
  recipe_id: string;
  meal: 'lunch' | 'dinner';
  portions: number;
  created_at: string;
  /** Tonight's version Claude saved on this meal (migration 0032), if any. */
  version?: unknown;
}

/** Something added by hand to the ad-hoc shop (toothpaste, bin bags). */
export interface AdhocItem {
  id: string;
  household_id: string;
  name: string;
  created_at: string;
}

export interface QuickItem {
  id: string;
  household_id: string;
  name: string;
  note: string | null;
  done: boolean;
  created_at: string;
}

export interface Product {
  id?: string;
  household_id: string;
  item_key: string;
  product_name: string;
  product_url: string | null;
  pack_size: number | null;
  pack_unit: string;
  price: number | null;
  pinned: boolean;
}

/** A Sainsbury's order as its emails describe it (migration 0030): confirmed at checkout, then picked with any swaps. */
export interface SainsburyOrder {
  id: string;
  order_number: string;
  status: 'confirmed' | 'picked' | 'cancelled';
  slot: string | null;
  delivery_date: string | null;
  total: number | null;
  item_count: number | null;
  amend_until: string | null;
  items: { name: string; qty: number | string | null; price: number | null }[];
  substitutions: { ordered: string; substitute: string; qty: number | string | null; price: number | null }[];
  missing: { name: string }[];
}

export interface BasketRun {
  id: string;
  plan_week_id: string;
  delivery: 'sun' | 'tue';
  status: 'requested' | 'filling' | 'done' | 'failed';
  /** Empty the Sainsbury's trolley before filling (the household changed the menu or ingredients). */
  empty_first?: boolean;
  requested_at: string;
  started_at?: string | null;
  finished_at: string | null;
  summary: string | null;
  /** How far Claude has got with the fill (migration 0028), for the Shop tab's progress bar. */
  progress?: { stage: 'starting' | 'emptying' | 'adding'; done: number | null; total: number | null; item: string | null; at?: string } | null;
}

// Cookidoo (Phase 6) -------------------------------------------------------------

export interface CookidooRun {
  id: string;
  plan_week_id: string;
  status: 'requested' | 'filling' | 'done' | 'failed';
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  summary: string | null;
}

/** One recipe sent to Cookidoo from its card (migration 0033), made by Claude on the owner's Mac. */
export interface CookidooSend {
  id: string;
  household_id: string;
  recipe_id: string;
  portions: number;
  status: 'requested' | 'filling' | 'done' | 'failed';
  requested_at: string;
  finished_at: string | null;
  summary: string | null;
}

/** A recipe link pasted on the Recipes tab, waiting for (or converted by) Claude on the owner's Mac. */
export interface RecipeImport {
  id: string;
  household_id: string;
  url: string;
  note: string | null;
  status: 'requested' | 'importing' | 'done' | 'failed';
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  recipe_id: string | null;
  summary: string | null;
}

/** "Rework with Claude": a request to rewrite one recipe, done in the Claude app through the connector (rework_recipe closes it). */
export interface RecipeRework {
  id: string;
  household_id: string;
  recipe_id: string;
  request: string;
  status: 'requested' | 'working' | 'done' | 'failed';
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  summary: string | null;
}

/** The recipe fields the editor changes. */
export interface RecipeEdit {
  title: string;
  subtitle: string | null;
  prep_minutes: number;
  finish_minutes: number;
}

// Pantry (Phase 7) ---------------------------------------------------------------

/** A recipe's make-ahead part that freezes well: its ingredient group and steps, how many to make, how long it keeps. */
export interface RecipeBatch { name: string; group: string; steps: string[]; makes: number; freezer_days: number }

export type BatchPlan = 'make' | 'made' | 'frozen' | 'frozen_ok';

/** Something cooked and kept: usually batch portions in the freezer. */
export interface PreparedItem {
  id: string;
  household_id: string;
  recipe_id: string | null;
  name: string;
  portions: number;
  location: 'freezer' | 'fridge';
  made_on: string;
  use_by: string | null;
}

/** A fridge or cupboard entry: a staple (have / low / out) or something you added, with an amount. */
export interface PantryEntry {
  id: string; // pantry_items.id
  name: string;
  location: 'fridge' | 'cupboard';
  qty: number | null;
  unit: string | null;
  staple: StapleStatus | null;
}

/** A "Start fresh" from Settings: the app part is done at once; the trolley and My Week are done by the Mac's tasks. */
export interface FreshStart {
  id: string;
  household_id: string;
  requested_at: string;
  my_week: { date: string; title: string; url: string | null }[];
  trolley_status: 'requested' | 'done' | 'failed';
  cookidoo_status: 'requested' | 'done' | 'failed';
  summary: string | null;
}
