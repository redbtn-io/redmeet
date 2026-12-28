import { getCookieValue } from '@redbtn/redauth';
import { clearSessionCookies } from '@redbtn/redauth/next';

import { refuseCrossOrigin } from '@/lib/api-gate';
import { getConfig } from '@/lib/config';
import { logger } from '@/lib/log';

/**
 * Sign out of the ecosystem session.
 *
 * **SIGN-OUT IS POST ONLY, AND THAT IS LOAD BEARING.**
 *
 * Next prefetches every in-viewport `<Link>`, so a sign-out reached from one
 * fires `GET /signout?_rsc=...` the moment any signed-in page renders, and the
 * response carries `red_session=; Max-Age=0; Domain=.redbtn.io`. Merely LOOKING
 * at a page would sign the person out of every redApp at once. Another app in
 * this estate shipped that defect, which is why the account menu holds a form
 * and not a link.
 *
 * `clearSessionCookies` returns TWO Set-Cookie headers on purpose: the shared
 * `.redbtn.io` cookie and a host-only one. A stale host-only cookie shadows the
 * domain cookie, so clearing one of them leaves the caller apparently signed in.
 * Each is appended RAW rather than set through the cookies API, because mixing
 * the two makes Next re-serialize the list and drop one.
 *
 * The cookies are only the browser's half. The session lives on accounts, and a
 * copy of the cookie would keep working there, so accounts is asked to end it,
 * the same way its own sign-out does.
 *
 * Only our own pages may ask. The browser sends the cookie along from any other
 * redbtn.io subdomain too, and accounts, whose own sign-out refuses those, would
 * only see this server asking. Never give our pages a `no-referrer` policy: it
 * turns the form's Origin into "null", and our own button would be refused.
 */
export const dynamic = 'force-dynamic';

/** Longest a sign-out waits for accounts before going on without it. */
const END_SESSION_TIMEOUT_MS = 2000;

/** Best effort: whatever accounts does, the person is signed out here. */
async function endSession(accountsUrl: string, token: string | null): Promise<void> {
  if (!token) return;
  let reason: string;
  try {
    const res = await fetch(new URL('/api/auth/logout', accountsUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(END_SESSION_TIMEOUT_MS),
    });
    if (res.ok) return;
    reason = `status ${res.status}`;
  } catch (error) {
    // The name only: a message could quote the header, and with it the token.
    reason = error instanceof Error ? error.name : 'unknown';
  }
  logger.warn('sign-out could not end the session on accounts', { reason });
}

/** 303, so the redirect that follows is unambiguously a GET. */
export async function POST(request: Request): Promise<Response> {
  const refused = refuseCrossOrigin(request);
  if (refused) return refused;
  const config = getConfig();
  // redauth's own reader, so a stale second cookie cannot make this end a
  // different session from the one the app treats as signed in.
  await endSession(
    config.accountsUrl,
    getCookieValue(request.headers.get('cookie'), config.cookieName),
  );
  const headers = new Headers({ Location: config.accountsUrl, 'cache-control': 'no-store' });
  for (const cookie of clearSessionCookies()) headers.append('Set-Cookie', cookie);
  return new Response(null, { status: 303, headers });
}

/** Deliberately inert: sends you home and clears nothing. */
export async function GET(): Promise<Response> {
  return new Response(null, {
    status: 303,
    headers: { Location: '/', 'cache-control': 'no-store' },
  });
}
