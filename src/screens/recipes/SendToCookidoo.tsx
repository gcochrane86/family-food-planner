import { useCallback, useEffect, useState } from 'react';
import { sendButton } from '../../lib/cookidoo';
import { repo } from '../../lib/repo';
import type { CookidooSend, RecipeDetail } from '../../lib/types';

const CHECK_MS = 10_000;

/** "Send to Cookidoo": Claude on the owner's Mac makes this recipe as a Created Recipe at the portions shown (only the
 *  Thermomix parts, like the weekly sync), and its Open in Cookidoo link appears when it's done. */
export function SendToCookidoo({ householdId, recipe, shown, onDone }: {
  householdId: string; recipe: RecipeDetail; shown: number; onDone: () => void;
}) {
  const [send, setSend] = useState<CookidooSend | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const check = useCallback(() => repo.getCookidooSend(recipe.id).then(setSend).catch(() => {}), [recipe.id]);
  useEffect(() => { void check(); }, [check]);

  const waiting = send?.status === 'requested' || send?.status === 'filling';
  // While it's on its way, look again every few seconds; when it lands, the recipe reloads with its new link.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      repo.getCookidooSend(recipe.id).then((s) => {
        setSend(s);
        if (s?.status === 'done') onDone();
      }).catch(() => {});
    }, CHECK_MS);
    return () => clearInterval(t);
  }, [waiting, recipe.id, onDone]);

  if (waiting) {
    return <p role="status" className="text-xs font-semibold text-muted">Sending to Cookidoo ({send!.portions} portions)… your Mac does this.</p>;
  }
  const button = sendButton(recipe, shown);
  if (!button) return null;

  async function ask(portions: number) {
    setAsking(true);
    setError(null);
    try {
      await repo.requestCookidooSend(householdId, recipe.id, portions);
      await check();
    } catch {
      setError("Couldn't ask for it. Check your connection and try again.");
    } finally {
      setAsking(false);
    }
  }

  return (
    <>
      {button && (
        <button type="button" disabled={asking} onClick={() => void ask(button.portions)}
          className="inline-flex items-center gap-1.5 rounded-full border border-accent px-3.5 py-1.5 text-sm font-semibold text-accent disabled:opacity-60">
          {button.label} ({button.portions} portions)
        </button>
      )}
      {send?.status === 'failed' && <span className="text-xs font-semibold text-warn">Last send didn't finish: {send.summary ?? 'no reason given.'}</span>}
      {error && <span role="alert" className="text-xs font-semibold text-warn">{error}</span>}
    </>
  );
}
