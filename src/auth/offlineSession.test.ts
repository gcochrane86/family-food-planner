import { afterEach, expect, test } from 'vitest';
import { offlineSignIn, rememberHousehold } from './offlineSession';

const session = { access_token: 'a', refresh_token: 'r', expires_at: 1, user: { id: 'u1' } };
afterEach(() => localStorage.clear());

test('with no signal, the last signed-in session and household are used, so the app opens on its saved copies', () => {
  localStorage.setItem('sb-abc-auth-token', JSON.stringify(session));
  rememberHousehold('u1', 'h1');
  expect(offlineSignIn(new Error('TypeError: Failed to fetch'), null)).toEqual({ session, householdId: 'h1' });
});

test('a session already in hand is used as it is', () => {
  rememberHousehold('u1', 'h1');
  const live = { ...session, access_token: 'live' };
  expect(offlineSignIn(new Error('Load failed'), live as never)).toEqual({ session: live, householdId: 'h1' });
});

test('not for a real error, someone else\'s household, or a phone that never signed in', () => {
  localStorage.setItem('sb-abc-auth-token', JSON.stringify(session));
  rememberHousehold('u1', 'h1');
  expect(offlineSignIn(new Error('invalid JWT'), null)).toBeNull();
  rememberHousehold('u2', 'h2');
  expect(offlineSignIn(new Error('Failed to fetch'), null)).toBeNull();
  localStorage.clear();
  expect(offlineSignIn(new Error('Failed to fetch'), null)).toBeNull();
});
