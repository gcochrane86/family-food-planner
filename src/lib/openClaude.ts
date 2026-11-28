// Opening the Claude app from the planner. On an iPhone or iPad a claude.ai link goes through a browser panel first,
// which stays behind as a blank white screen over the planner once the Claude app takes over. The app's own link
// (claude://claude.ai/…, the same path) opens it directly. A computer opens claude.ai in a new tab as before.

/** The Claude app's own link for a claude.ai link. */
export const claudeAppUrl = (url: string) => url.replace(/^https:\/\/claude\.ai\//, 'claude://claude.ai/');

/** An iPhone or iPad (iPadOS Safari says it's a Mac, but a Mac has no touch screen). */
export function onAppleTouch(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1);
}

/** Opens a claude.ai link in the Claude app where there is one. If the app doesn't take over within a moment (not
 *  installed), claude.ai opens instead. Call it straight from the tap, before anything is awaited. */
export function openInClaude(url: string, go: (to: string) => void = (to) => { window.location.href = to; }): void {
  if (!onAppleTouch()) { window.open(url, '_blank', 'noopener'); return; }
  let left = false;
  const away = () => { left = true; };
  window.addEventListener('blur', away);
  document.addEventListener('visibilitychange', away);
  go(claudeAppUrl(url));
  setTimeout(() => {
    window.removeEventListener('blur', away);
    document.removeEventListener('visibilitychange', away);
    if (!left) window.open(url, '_blank', 'noopener');
  }, 1500);
}
