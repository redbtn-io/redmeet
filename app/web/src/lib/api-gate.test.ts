/**
 * Which pages may send a change.
 *
 * The session itself is stubbed: what matters here is where the
 * request says it came from, and what the caller is told.
 */
import { describe, expect, it, vi } from 'vitest';

import { gate } from './api-gate';

const { resolveSession } = vi.hoisted(() => ({ resolveSession: vi.fn() }));
vi.mock('@/lib/session', () => ({ resolveSession }));

const user = { userId: 'host', email: 'host@example.test', accountLevel: 4, sid: 'sid' };
const signedIn = { ok: true, user, liveness: 'verified' };

async function answer(headers: Record<string, string>, opts = { mutate: true }) {
  const res = await gate(new Request('https://10.0.0.7:3000/api/v0/profile', { headers }), opts);
  return res.ok ? 'let through' : [res.response.status, await res.response.json()];
}

describe('the gate, for a signed-in caller', () => {
  it('lets a change through from our own pages, and from what is not a browser', async () => {
    resolveSession.mockResolvedValue(signedIn);
    const ours: Record<string, string>[] = [
      { origin: 'https://meet.redbtn.io' },
      { origin: 'https://10.0.0.7:3000' },
      { 'sec-fetch-site': 'same-origin' },
      { 'sec-fetch-site': 'none' },
      {},
    ];
    for (const headers of ours) expect(await answer(headers)).toBe('let through');
  });

  it('refuses a change from any other page, and says which check it failed', async () => {
    resolveSession.mockResolvedValue(signedIn);
    for (const origin of ['https://other.redbtn.io', 'https://foreign.example', 'null']) {
      expect(await answer({ origin, 'sec-fetch-site': 'same-origin' })).toEqual([
        403,
        { error: 'Cross-origin request refused' },
      ]);
    }
    for (const site of ['same-site', 'cross-site']) {
      expect(await answer({ 'sec-fetch-site': site })).toEqual([
        403,
        { error: 'Cross-site request refused' },
      ]);
    }
  });

  it('asks nothing about the page for a read, and looks at the session first', async () => {
    const elsewhere = { origin: 'https://foreign.example' };
    resolveSession.mockResolvedValue(signedIn);
    expect(await answer(elsewhere, { mutate: false })).toBe('let through');
    resolveSession.mockResolvedValue({ ...signedIn, liveness: 'degraded' });
    expect(await answer(elsewhere)).toEqual([
      503,
      { error: 'Session store unreachable; changes are disabled right now' },
    ]);
    resolveSession.mockResolvedValue({ ok: false, status: 401, error: 'Not authenticated' });
    expect(await answer(elsewhere)).toEqual([401, { error: 'Not authenticated' }]);
  });
});
