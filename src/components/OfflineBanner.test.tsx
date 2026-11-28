import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OfflineStatus } from '../lib/offline/offline';
import OfflineBanner, { savedWhen } from './OfflineBanner';

const h = vi.hoisted(() => {
  let status = { savedAt: null, pending: 0, sending: false, dropped: 0 } as OfflineStatus;
  const listeners = new Set<() => void>();
  return {
    set: (s: Partial<OfflineStatus>) => { status = { ...status, ...s }; listeners.forEach((l) => l()); },
    offline: {
      status: () => status,
      subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
      clearDropped: vi.fn(() => h.set({ dropped: 0 })),
    },
  };
});
vi.mock('../lib/repo', () => ({ offline: h.offline }));
afterEach(() => act(() => h.set({ savedAt: null, pending: 0, sending: false, dropped: 0 })));

test('online with nothing waiting, there is no banner', () => {
  render(<OfflineBanner />);
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('offline it says the screen is a saved copy and when it was saved, and counts changes waiting', () => {
  render(<OfflineBanner />);
  act(() => h.set({ savedAt: Date.parse('2026-11-28T14:32:00Z'), pending: 3 }));
  expect(screen.getByRole('status')).toHaveTextContent(/Offline: showing what was saved at/);
  expect(screen.getByRole('status')).toHaveTextContent("3 changes waiting to send. They'll go when there's signal.");
  act(() => h.set({ sending: true }));
  expect(screen.getByRole('status')).toHaveTextContent('3 changes waiting to send: sending now…');
});

test('changes the server turned down are reported until you say OK', async () => {
  render(<OfflineBanner />);
  act(() => h.set({ dropped: 1 }));
  expect(screen.getByRole('status')).toHaveTextContent("1 change couldn't be saved when the signal came back");
  await userEvent.click(screen.getByRole('button', { name: 'OK' }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

test('savedWhen: the time today, the day and time before that (London time)', () => {
  const now = Date.parse('2026-11-28T18:00:00Z');
  expect(savedWhen(Date.parse('2026-11-28T14:32:00Z'), now)).toBe('14:32');
  expect(savedWhen(Date.parse('2026-11-27T09:05:00Z'), now)).toBe('Fri 27 Nov, 09:05');
});
