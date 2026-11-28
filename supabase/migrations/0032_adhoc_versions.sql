-- Tonight's version on an ad-hoc meal (28 Nov 2026): the ad-hoc plan's meals have no days, so Claude saves a changed
-- version (a swapped ingredient, a different method) on the meal itself, as it does on a day's meal (0015). The
-- saved recipe is untouched; the ad-hoc shop, the recipe card and cook mode use the version when opened from the plan.
alter table public.adhoc_meals add column version jsonb;
