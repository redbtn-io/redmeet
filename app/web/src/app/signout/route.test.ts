/**
 * Sign-out ends the session on accounts, not just the cookie.
 *
 * Accounts is a local HTTP stub here: it answers, fails, or
 * never answers, and the sign-out has to come out the same.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';

import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetConfig } from '@/lib/config';
import { proxy } from '@/proxy';

import { GET, POST } from './route';

describe('signing out', () => {
  let accounts: Server;
  let accountsUrl: string;
  let answer: (res: ServerResponse) => void;
  const calls: Array<{ method?: string; url?: string; authorization?: string }> = [];

  beforeAll(async () => {
    accounts = createServer((req, res) => {
      calls.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
      answer(res);
    });
    await new Promise<void>((resolve) => accounts.listen(0, '127.0.0.1', resolve));
    const address = accounts.address();
    accountsUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  });

  beforeEach(() => {
    calls.length = 0;
    answer = (res) => res.end('{"ok":true}');
    vi.stubEnv('ACCOUNTS_URL', accountsUrl);
    resetConfig();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    resetConfig();
  });

  afterAll(() => {
    accounts.closeAllConnections();
    accounts.close();
  });

  const signOut = (
    cookie = 'theme=dark; red_session=the.session.jwt',
    sentFrom: Record<string, string> = {},
  ) =>
    POST(
      new Request('https://meet.example.org/signout', {
        method: 'POST',
        headers: { cookie, ...sentFrom },
      }),
    );

  function expectSignedOut(res: Response): void {
    expect(res.status).toBe(303);
    const cleared = res.headers.getSetCookie();
    expect(cleared.length).toBe(2);
    for (const cookie of cleared) expect(cookie).toMatch(/^red_session=;/);
  }

  it('asks accounts to end the session, then clears both cookies', async () => {
    const res = await signOut();
    expect(calls).toEqual([
      { method: 'POST', url: '/api/auth/logout', authorization: 'Bearer the.session.jwt' },
    ]);
    expectSignedOut(res);
    expect(res.headers.get('location')).toBe(accountsUrl);
  });

  it('ends the session the app reads when a second cookie shadows the first', async () => {
    await signOut('red_session=in.use.jwt; red_session=stale.copy.jwt');
    expect(calls.map((call) => call.authorization)).toEqual(['Bearer in.use.jwt']);
  });

  it('signs out here even when accounts fails, is down, or never answers', async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      answer = (res) => res.writeHead(500).end();
      expectSignedOut(await signOut());

      answer = () => undefined;
      const started = Date.now();
      expectSignedOut(await signOut());
      expect(Date.now() - started).toBeLessThan(4000);

      vi.stubEnv('ACCOUNTS_URL', 'http://127.0.0.1:9');
      resetConfig();
      expectSignedOut(await signOut());
    } finally {
      log.mockRestore();
    }
    expect(lines.map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual([
      'status 500',
      'TimeoutError',
      'TypeError',
    ]);
    expect(lines.join()).not.toContain('the.session.jwt');
  }, 15000);

  it('works from our own pages, by the public address and by the one in the request', async () => {
    const ours: Record<string, string>[] = [
      { origin: 'https://meet.redbtn.io', 'sec-fetch-site': 'same-origin' },
      { origin: 'https://meet.example.org' },
      { 'sec-fetch-site': 'same-origin' },
      {},
    ];
    for (const sentFrom of ours) expectSignedOut(await signOut(undefined, sentFrom));
    expect(calls.length).toBe(4);
  });

  it('refuses every other page, and leaves the session and the cookies alone', async () => {
    const others: Record<string, string>[] = [
      { origin: 'https://other.redbtn.io', 'sec-fetch-site': 'same-site' },
      { origin: 'https://foreign.example', 'sec-fetch-site': 'cross-site' },
      { origin: 'null' },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site' },
    ];
    for (const sentFrom of others) {
      const res = await signOut(undefined, sentFrom);
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    expect(calls).toEqual([]);
  });

  it('may go on to accounts under the policy of our pages, and nowhere else', async () => {
    // Public pages too: from there a signed-in host reaches the dashboard without a new load.
    for (const path of ['/', '/studio', '/join/abc']) {
      const page = await proxy(new NextRequest(`https://meet.example.org${path}`));
      const rules = page.headers.get('content-security-policy')!.split('; ');
      expect(rules.filter((rule) => rule.startsWith('form-action'))).toEqual([
        "form-action 'self' https://accounts.redbtn.io",
      ]);
    }
  });

  it('a GET, which is what a link prefetch sends, does nothing', async () => {
    const res = await GET();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get('location')).toBe('/');
    expect(calls).toEqual([]);
  });
});
