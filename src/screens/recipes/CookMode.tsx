import { useEffect, useRef, useState } from 'react';
import ProgressLine from '../../components/ProgressLine';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import ErrorBanner from '../../components/ErrorBanner';
import { resizeImage } from '../../lib/image';
import { machineLabel, stepIngredients, withFahrenheit } from '../../lib/recipes';
import { repo } from '../../lib/repo';
import { adhocParam, dayParams, dayQuery, loadDayRecipe } from '../../lib/dayRecipe';
import { stepPhotos } from '../../lib/todayHour';
import { photoCost } from './RecipeCard';
import type { RecipeStep } from '../../lib/types';
import { useAsync } from '../settings/useAsync';
import { StepText } from './MachineBadge';
import { useWakeLock } from '../../lib/wakeLock';
import { Tile } from '../../components/IngredientCard';
import { ingredientTiles } from '../../lib/getOut';
import PhotoFrame from '../../components/PhotoFrame';
import ListenSwitch from '../../components/ListenSwitch';
import CutGuideView from '../../components/CutGuide';
import { cutGuide } from '../../lib/cutGuide';
import { speakable } from '../../lib/voice';
import { textAmountsNote } from '../../lib/stepAmounts';
import { askClaudeUrl, versionKey } from '../../lib/askClaude';
import { openInClaude } from '../../lib/openClaude';

export default function CookMode() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const { householdId } = useAuth();
  // Opened from a day (…&day=&slot=), it's that day's tonight's version if there is one.
  const [dayP] = useSearchParams();
  const at = dayParams(dayP);
  // Or from the ad-hoc plan (…&adhoc=<meal>): that meal's tonight's version.
  const adhoc = at ? null : adhocParam(dayP);
  const { data: recipe, setData, error, loading, reload } = useAsync(() => loadDayRecipe(id, householdId, at, adhoc), [id, householdId, at?.day, at?.slot, adhoc]);
  const { data: kit } = useAsync(() => (householdId ? repo.listEquipment(householdId) : Promise.resolve([])), [householdId]);
  // The ingredient cartoons (made in Today's hour), by ingredient.
  const { data: prep, reload: reloadPrep } = useAsync(() => (householdId ? repo.listPrepPhotos(householdId) : Promise.resolve([])), [householdId]);
  const icons = Object.fromEntries((prep ?? []).map((p) => [p.key, p.path]));
  const kitPhotos = Object.fromEntries((kit ?? []).filter((e) => e.photo).map((e) => [e.code, { path: e.photo!, name: e.name }]));
  const [index, setIndex] = useState(0);
  // The ingredient whose cut guide is open (tap a card); `made`: a chopping picture was made from it.
  const [cutting, setCutting] = useState<{ name: string; qty: string; note: string | null; made?: boolean } | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newPhoto, setNewPhoto] = useState<{ hint: string; busy: boolean; error: string | null } | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  useWakeLock();

  // After "Ask Claude", watch for 30 minutes for tonight's version Claude saves (approved in the Claude app, beside cook
  // mode on an iPad), and show it in place on the same step. Only when opened from a day: that's where it's saved.
  const [watchUntil, setWatchUntil] = useState(0);
  const [updated, setUpdated] = useState(false);
  const current = useRef(recipe);
  current.current = recipe;
  const atKey = at ? `${at.day}|${at.slot}` : adhoc ? `adhoc|${adhoc}` : '';
  useEffect(() => {
    if (!watchUntil || !atKey || !householdId) return;
    const [day, slot] = atKey.split('|') as [string, NonNullable<typeof at>['slot']];
    let live = true;
    let busy = false;
    let shown: ReturnType<typeof setTimeout> | null = null;
    const check = async () => {
      if (busy || !live) return;
      if (Date.now() > watchUntil) { setWatchUntil(0); return; }
      busy = true;
      try {
        const fresh = day === 'adhoc' ? await loadDayRecipe(id, householdId, null, slot) : await loadDayRecipe(id, householdId, { day, slot });
        const was = current.current;
        if (live && fresh && was && versionKey(fresh) !== versionKey(was)) {
          setData(fresh);
          setUpdated(true);
          if (shown) clearTimeout(shown);
          shown = setTimeout(() => setUpdated(false), 8000);
        }
      } catch { /* try again next time */ } finally { busy = false; }
    };
    const timer = setInterval(() => void check(), 5000);
    const onBack = () => { if (document.visibilityState !== 'hidden') void check(); };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      live = false; clearInterval(timer); if (shown) clearTimeout(shown);
      window.removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onBack);
    };
  }, [watchUntil, atKey, id, householdId, setData]);

  const close = () => navigate(`/recipes/${id}${at || adhoc ? `?${dayQuery(at, adhoc)}` : ''}`);
  // The portions picked on the recipe page, so each step's amounts match the ingredients list.
  const [params] = useSearchParams();
  const portions = Number(params.get('portions'));
  const shell = 'fixed inset-0 z-50 flex flex-col bg-white text-[#1B211D]';
  const pad = {
    paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
    paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
    paddingLeft: 'max(20px, env(safe-area-inset-left, 0px))',
    paddingRight: 'max(20px, env(safe-area-inset-right, 0px))',
  };

  if (error) return <div className={shell} style={pad}><ErrorBanner message={error} onRetry={reload} /></div>;
  if (loading || !recipe) {
    return <div className={shell} style={pad}>{!loading && <p>This recipe isn't in your library.</p>}{loading && <p>Loading…</p>}</div>;
  }

  const prepSteps = recipe.steps.filter((s) => s.phase === 'prep_8pm').sort((a, b) => a.position - b.position);
  const finishSteps = recipe.steps.filter((s) => s.phase === 'finish').sort((a, b) => a.position - b.position);
  // Every step in cooking order; prep steps say they can be done the day before (or need the night before).
  const steps = [...prepSteps, ...finishSteps];
  const step: RecipeStep | undefined = steps[Math.min(index, steps.length - 1)];
  const last = index >= steps.length - 1;

  function askClaude() {
    if (!step || !recipe) return;
    openInClaude(askClaudeUrl({
      title: recipe.title, stepNo: index + 1, stepTotal: steps.length, stepTitle: step.title, stepBody: step.body,
      portions: portions > 0 ? portions : recipe.base_portions, at, adhoc: !!adhoc,
    }));
    if (at || adhoc) setWatchUntil(Date.now() + 30 * 60 * 1000);
  }

  const goBack = () => { if (index > 0) { setIndex((i) => i - 1); setPhotoError(null); } };
  const goNext = () => { if (!last) { setIndex((i) => i + 1); setPhotoError(null); } };

  /** Swipe left for the next step, right to go back. Mostly-vertical drags scroll instead. */
  function onTouchEnd(e: React.TouchEvent) {
    const start = touch.current;
    touch.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (dx < 0) goNext(); else goBack();
  }

  /** "Make a new photo ✨": an AI photo of this step from your own one-sentence description (or the recipe's). */
  async function makeNewPhoto() {
    if (!newPhoto || !step?.id || !recipe) return;
    const hint = newPhoto.hint.trim();
    const own = !!step.image_path && step.image_source !== 'generated';
    const opts = { ...(hint ? { hint } : {}), ...(own ? { replaceOwn: true } : {}) };
    setNewPhoto({ ...newPhoto, busy: true, error: null });
    try {
      const path = Object.keys(opts).length
        ? await repo.generateStepPhoto(recipe.id, step.id, !!step.image_path, true, opts)
        : await repo.generateStepPhoto(recipe.id, step.id, !!step.image_path, true);
      setData({ ...recipe, steps: recipe.steps.map((s) => (s.id === step.id ? { ...s, image_path: path, image_source: 'generated' as const, photo_hint: hint || s.photo_hint } : s)) });
      setNewPhoto(null);
    } catch (e) {
      setNewPhoto({ hint: newPhoto.hint, busy: false, error: `Couldn't make the photo: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  async function addPhoto(file: File | undefined) {
    if (!file || !step?.id || !recipe) return;
    setPhotoError(null);
    setSaving(true);
    try {
      const blob = await resizeImage(file);
      const path = await repo.uploadStepPhoto(householdId!, step.id, blob);
      setData({ ...recipe, steps: recipe.steps.map((s) => (s.id === step.id ? { ...s, image_path: path, image_source: 'own' as const } : s)) });
    } catch {
      setPhotoError("Couldn't save the photo. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={shell} style={pad}>
      {cutting && (
        <CutGuideView name={cutting.name} qty={cutting.qty} note={cutting.note}
          photo={icons[cutGuide(cutting.name, cutting.qty, cutting.note)?.prep.key ?? ''] ?? null}
          onMake={async () => { const path = await repo.generatePrepPhoto(householdId!, cutting.name, cutting.note); setCutting((c) => c && { ...c, made: true }); return path; }}
          onClose={() => { if (cutting.made) void reloadPrep(); setCutting(null); }} />
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={askClaude} disabled={!step}
            className="h-10 rounded-full bg-[#E9ECE4] px-4 text-sm font-semibold text-[#1B211D] disabled:opacity-35">Ask Claude</button>
          {updated && <span role="status" className="rounded-full bg-[#2D6A3E] px-3 py-1 text-sm font-semibold text-white">Updated from Claude</span>}
        </div>
        <div className="relative flex items-center gap-2">
          <ListenSwitch light onNext={goNext} onBack={goBack} text={() => (step ? speakable(step.title, step.body) : '')} />
          <button type="button" aria-label="Cook mode settings" aria-haspopup="menu" aria-expanded={menuOpen} disabled={!step}
            onClick={() => setMenuOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false); }}
            className="grid h-10 w-10 place-items-center rounded-full bg-[#E9ECE4] text-lg text-[#1B211D] disabled:opacity-35">⚙︎</button>
          {menuOpen && step && (
            <div role="menu" className="absolute right-12 top-11 z-10 grid min-w-56 rounded-xl bg-[#1F2822] p-1 shadow-lg"
              onKeyDown={(e) => { if (e.key === 'Escape') setMenuOpen(false); }}>
              <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setNewPhoto({ hint: step.photo_hint ?? '', busy: false, error: null }); }}
                className="rounded-lg px-3 py-2 text-left text-sm font-semibold text-white hover:bg-white/10">Make a new photo ✨</button>
              <label htmlFor="step-photo-input" role="menuitem" tabIndex={0} onClick={() => setMenuOpen(false)}
                className="cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold text-white hover:bg-white/10">
                Use your own photo
              </label>
            </div>
          )}
          <button type="button" onClick={close} aria-label="Exit cook mode" className="grid h-10 w-10 place-items-center rounded-full bg-[#E9ECE4] text-xl">×</button>
        </div>
      </div>


      <section aria-label="Step" onTouchStart={(e) => { const t = e.touches[0]; touch.current = t ? { x: t.clientX, y: t.clientY } : null; }} onTouchEnd={onTouchEnd}
        className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-start gap-5 overflow-auto py-4 md:grid md:max-w-6xl md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] md:content-start md:items-start md:gap-10">
        {!step ? (
          <p className="text-xl">No steps for this recipe.</p>
        ) : (
          <>
            <div className="flex flex-col gap-5">
            <p className="font-mono text-sm text-[#2D6A3E]">
              {recipe.title.toUpperCase()} · Step {index + 1} of {steps.length}{step.at_minute !== null ? ` · at ${step.at_minute} min` : ''}{step.timer_minutes ? ` · ${step.timer_minutes} min` : ''}
            </p>
            {recipe.versionNote && <p className="self-start rounded-xl bg-[#FBEFD0] px-3 py-1.5 text-sm text-[#7A4F00]">Tonight's version: {recipe.versionNote}</p>}
            {step.phase === 'prep_8pm' && <PrepBadge step={step} />}
            <h1 className="text-[clamp(28px,5vw,46px)] font-bold text-[#1B211D]">{step.title}</h1>
            {(step as { changed?: boolean }).changed && recipe.versionNote && <span className="self-start rounded-full bg-[#2D6A3E] px-3 py-0.5 text-sm font-semibold text-white">Changed tonight</span>}
            {step.machine && (
              <div className="self-start font-mono text-[clamp(22px,3vw,32px)] font-bold leading-tight text-[#1B211D]">
                <small className="mb-0.5 block font-sans text-sm font-semibold text-[#5D6760]">{machineLabel(step.machine)}</small>
                {withFahrenheit(step.settings)}
              </div>
            )}
            <p className="text-[clamp(19px,2.8vw,28px)] leading-snug text-[#1B211D] [&_b]:text-[#1B211D]"><StepText text={step.body} /></p>
            {(() => {
              const note = textAmountsNote(step.body, portions > 0 ? portions / recipe.base_portions : 1, recipe.base_portions);
              return note && <p className="m-0 self-start rounded-xl bg-[#FBEFD0] px-3 py-1.5 text-sm text-[#7A4F00]">{note}</p>;
            })()}
            {(() => {
              // What this step uses, as the same cards as Today's hour, scaled to the portions picked on the recipe.
              const factor = portions > 0 ? portions / recipe.base_portions : 1;
              const tiles = ingredientTiles(stepIngredients(step.body, recipe.ingredients).map((i) => ({ i, factor })), icons, { water: true });
              return tiles.length > 0 && (
                <ul aria-label="For this step" className="m-0 grid list-none grid-cols-3 gap-3 p-0 sm:grid-cols-4">
                  {tiles.map((t) => <Tile key={t.name} item={t} note={t.note} onTap={cutGuide(t.name, t.qty, t.note) ? () => setCutting({ name: t.name, qty: t.qty, note: t.note }) : undefined} />)}
                </ul>
              );
            })()}
            </div>
            <div className="flex flex-col gap-3">
              {(() => {
                // The step's photo; a machine-only step shows your photo of the machine; else the recipe's photo.
                const [pic] = stepPhotos(recipe, step, kitPhotos);
                if (!pic) return null;
                const path = pic.path;
                const alt = !step.image_path ? pic.alt : step.image_source === 'generated' ? 'Photo of this step' : 'Your photo of this step';
                return <PhotoFrame photos={[{ path, alt }]} />;
              })()}
            {photoError && <ErrorBanner message={photoError} />}
            {saving && <p className="m-0 text-sm font-semibold text-[#2D6A3E]">Saving photo…</p>}
            <input id="step-photo-input" type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Add photo" disabled={saving}
              onChange={(e) => { void addPhoto(e.target.files?.[0]); e.target.value = ''; }} />
            </div>
          </>
        )}
      </section>

      {newPhoto && step && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-black/60 p-5" onClick={(e) => { if (e.target === e.currentTarget && !newPhoto.busy) setNewPhoto(null); }}>
          <div role="dialog" aria-modal="true" aria-label="New photo for this step" className="grid w-full max-w-md gap-3 rounded-2xl bg-[#1F2822] p-5 text-white">
            <h2 className="text-xl font-bold">New photo: {step.title}</h2>
            <label className="grid gap-1.5 text-sm font-semibold">
              What should the picture show? (optional)
              <textarea rows={5} maxLength={600} autoFocus disabled={newPhoto.busy} value={newPhoto.hint}
                onChange={(e) => setNewPhoto({ ...newPhoto, hint: e.target.value })}
                placeholder="e.g. Chickpeas bubbling in a creamy tomato sauce"
                className="rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-base font-normal text-white placeholder:text-[#9AA89F]" />
            </label>
            <p className="m-0 text-sm text-[#9AA89F]">
              About {photoCost(1)}.{step.image_path && step.image_source !== 'generated' ? ' This replaces your own photo.' : ''}
            </p>
            {newPhoto.busy && <div role="status" className="grid gap-2"><p className="m-0 font-semibold text-lcd-ink">Making your photo… this takes about 10–20 seconds.</p><ProgressLine /></div>}
            {newPhoto.error && <p role="alert" className="m-0 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{newPhoto.error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={newPhoto.busy} onClick={() => setNewPhoto(null)} className="rounded-xl bg-white/10 px-4 py-2.5 font-semibold disabled:opacity-40">Cancel</button>
              <button type="button" disabled={newPhoto.busy} onClick={() => void makeNewPhoto()} className="rounded-xl bg-lcd-ink px-4 py-2.5 font-semibold text-[#0A0E0B] disabled:opacity-60">Make photo</button>
            </div>
          </div>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-3xl justify-between gap-3 md:max-w-6xl">
        <button type="button" disabled={index === 0} onClick={goBack}
          className="rounded-xl bg-[#E9ECE4] px-6 py-3.5 text-base font-semibold text-[#1B211D] disabled:opacity-35">Back</button>
        <button type="button" onClick={() => { if (last) close(); else goNext(); }}
          className="rounded-xl bg-[#2D6A3E] px-6 py-3.5 text-base font-semibold text-white">
          {last ? 'Done' : 'Next step'}
        </button>
      </div>
    </div>
  );
}

/** A prep step's badge: it can be done the day before in Today's hour, or must be. */
export function PrepBadge({ step }: { step: RecipeStep }) {
  return (
    <small className="w-max rounded-full bg-evening-soft px-2.5 py-0.5 text-xs font-semibold text-evening">
      {step.needs_night_before ? 'Needs the night before' : 'Can be done the day before'}
    </small>
  );
}
