import { afterEach, expect, test, vi } from 'vitest';
import { claudeAppUrl, openInClaude } from './openClaude';

const IPAD = 'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const setUA = (ua: string) => Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
const original = window.navigator.userAgent;
afterEach(() => { setUA(original); vi.useRealTimers(); vi.restoreAllMocks(); });

test('claudeAppUrl turns a claude.ai link into the Claude app’s own link, keeping the question', () => {
  expect(claudeAppUrl('https://claude.ai/new?q=Hi%20there')).toBe('claude://claude.ai/new?q=Hi%20there');
  expect(claudeAppUrl('https://claude.ai/new')).toBe('claude://claude.ai/new');
});

test('on an iPad or iPhone it opens the Claude app directly, with no browser panel left behind', () => {
  setUA(IPAD);
  vi.useFakeTimers();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const go = vi.fn();
  openInClaude('https://claude.ai/new?q=x', go);
  expect(go).toHaveBeenCalledWith('claude://claude.ai/new?q=x');
  window.dispatchEvent(new Event('blur'));
  vi.advanceTimersByTime(3000);
  expect(open).not.toHaveBeenCalled();
});

test('if the Claude app doesn’t open (not installed), it falls back to claude.ai', () => {
  setUA(IPAD);
  vi.useFakeTimers();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  openInClaude('https://claude.ai/new?q=x', vi.fn());
  vi.advanceTimersByTime(3000);
  expect(open).toHaveBeenCalledWith('https://claude.ai/new?q=x', '_blank', 'noopener');
});

test('on a computer it opens claude.ai in a new tab as before', () => {
  setUA('Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15');
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const go = vi.fn();
  openInClaude('https://claude.ai/new?q=x', go);
  expect(open).toHaveBeenCalledWith('https://claude.ai/new?q=x', '_blank', 'noopener');
  expect(go).not.toHaveBeenCalled();
});
