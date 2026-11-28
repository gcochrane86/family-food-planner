import { openInClaude } from '../../lib/openClaude';
import { removeToAdd, useOnline, useRecipesToAdd } from '../../lib/recipesToAdd';

/** Recipes added with no signal, waiting to go to Claude: one tap each once there's signal. */
export default function RecipesToAdd() {
  const items = useRecipesToAdd();
  const online = useOnline();
  if (!items.length) return null;
  return (
    <section aria-label="Recipes to add" className="grid gap-2 rounded-2xl border border-yolk bg-yolk-soft p-4">
      <h2 className="m-0 text-lg font-bold">Recipes to add</h2>
      <p className="m-0 text-sm">{online ? 'Added with no signal. Send each to Claude to add it.' : "Added with no signal. They can go to Claude once you've got signal."}</p>
      <ul className="m-0 grid list-none gap-2 p-0">
        {items.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2">
            <span className="min-w-0 break-words font-semibold">{r.label}</span>
            <span className="flex gap-2">
              <button type="button" disabled={!online} onClick={() => { openInClaude(`https://claude.ai/new?q=${encodeURIComponent(r.ask)}`); removeToAdd(r.id); }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-accent-ink disabled:opacity-50">Send to Claude</button>
              <button type="button" aria-label={`Remove ${r.label}`} onClick={() => removeToAdd(r.id)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-sm font-semibold">Remove</button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
