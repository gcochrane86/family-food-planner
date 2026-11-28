// "Ask Claude" in Cook mode: opens the Claude app (beside Cook mode on an iPad) with the recipe and the step on screen,
// so the household can talk it through in Claude's voice mode. Claude changes the day through the connector
// (set_tonights_version, approved in Claude); Cook mode watches for that and updates in place.
import type { SlotKind } from './types';

export interface CookingContext {
  title: string; stepNo: number; stepTotal: number; stepTitle: string; stepBody: string; portions: number;
  at: { day: string; slot: SlotKind } | null;
  /** Opened from the ad-hoc plan (meals with no day). */
  adhoc?: boolean;
}

const MAX_STEP = 600;

/** What the new Claude chat starts with. */
export function cookingQuestion(c: CookingContext): string {
  const body = c.stepBody.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const step = body.length > MAX_STEP ? `${body.slice(0, MAX_STEP - 1)}…` : body;
  const day = c.adhoc ? ' from my ad-hoc plan' : c.at ? ` for ${c.at.day} (${c.at.slot})` : '';
  const save = c.adhoc
    ? `If we change anything, save it with set_tonights_version with adhoc: "${c.title}" so my cook mode updates; the saved recipe stays as it is.`
    : c.at
    ? `If we change anything, save it with set_tonights_version for ${c.at.day} (${c.at.slot}) so my cook mode updates; the saved recipe stays as it is.`
    : 'If we change anything, ask me which day it\'s for, then save it with set_tonights_version; the saved recipe stays as it is.';
  return [
    `I'm cooking "${c.title}" from the Family Food Planner${day}, ${c.portions} portions, and I'm on step ${c.stepNo} of ${c.stepTotal}, "${c.stepTitle}": ${step}`,
    `Read the recipe with get_recipe (and my cupboard with get_pantry if it helps). I'll ask you about this step by voice: keep answers short, I'm at the hob.`,
    save,
  ].join('\n\n');
}

export const askClaudeUrl = (c: CookingContext) => `https://claude.ai/new?q=${encodeURIComponent(cookingQuestion(c))}`;

/** A fingerprint of what Cook mode shows from tonight's version: when it changes, Claude saved something. */
export function versionKey(r: { versionNote?: string; steps: unknown[]; ingredients: unknown[] }): string {
  return JSON.stringify([r.versionNote ?? null, r.steps, r.ingredients]);
}
