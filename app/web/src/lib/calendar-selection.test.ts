/**
 * Saving which calendars block slots, while one of the host's
 * accounts cannot be read.
 *
 * Through the real route, against a real MongoDB
 * (TEST_MONGODB_URI, skips without it, own database names like
 * the other suites) and the stand-in for the calendar gateway
 * that the browser tests use.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { Gateway } from '../../e2e/gateway';

const TEST_URI = process.env.TEST_MONGODB_URI;

function ownDbUri(uri: string, name: string): string {
  const [base = '', query] = uri.split('?');
  return `${base.replace(/\/[^/]*$/, '')}/${name}${query ? `?${query}` : ''}`;
}

describe.skipIf(!TEST_URI)('saving calendars', () => {
  let mongoose: typeof import('mongoose').default;
  let PATCH: typeof import('@/app/api/v0/profile/route').PATCH;
  let MeetHost: typeof import('@/models/meet-host').MeetHost;
  let host: import('mongoose').HydratedDocument<import('@/models/meet-host').MeetHostDoc>;
  let gateway: Gateway;
  let jwt: string;

  beforeAll(async () => {
    gateway = await Gateway.listen(0);
    process.env.MONGODB_URI = ownDbUri(TEST_URI!, 'redmeet-selection-test');
    process.env.AUTH_MONGODB_URI = ownDbUri(TEST_URI!, 'redmeet-selection-auth-test');
    process.env.JWT_SECRET = 'selection-test-jwt-secret-that-is-long-enough';
    process.env.REDMEET_ENCRYPTION_KEY = 'ab'.repeat(32);
    process.env.REDMEET_DEFAULT_BRAND_ID = 'redbtn';
    process.env.BASE_URL = 'https://meet.redbtn.io';
    process.env.MCP_GATEWAY_URL = gateway.url;
    mongoose = (await import('mongoose')).default;
    await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.dropDatabase();
    (await import('@/lib/config')).resetConfig();
    const session = await import('@/lib/session');
    session.resetAuth();
    ({ PATCH } = await import('@/app/api/v0/profile/route'));
    ({ MeetHost } = await import('@/models/meet-host'));
    const user = { userId: 'selection-owner', email: 'host@example.com', accountLevel: 4 };
    jwt = (
      (await session.getAuth().createSessionWithDevice(user, { userAgent: 'test' })) as { jwt: string }
    ).jwt;
    host = await MeetHost.create({
      ownerId: user.userId,
      ownerEmail: user.email,
      slug: 'selectionhost',
      displayName: 'Selection Host',
      timeZone: 'America/New_York',
    });
    const { sealSecret, credentialAad } = await import('@/lib/secrets');
    host.gatewayCredential = sealSecret('selection-token', credentialAad(String(host._id)));
    await host.save();
  }, 30000);

  afterAll(async () => {
    await gateway?.close();
    await mongoose?.disconnect();
  });

  const WORK = { connectionId: 'c-work', calendarId: 'Office' };
  const HOME = { connectionId: 'c-home', calendarId: 'Family' };

  beforeEach(async () => {
    gateway.accounts = [
      { connectionId: 'c-work', email: 'work@example.com', calendars: ['Office', 'Team'] },
      { connectionId: 'c-home', email: 'home@example.com', calendars: ['Family', 'Sport'], broken: true },
    ];
    await MeetHost.updateOne(
      { _id: host._id },
      {
        $set: {
          calendarSelection: [
            { ...WORK, email: 'work@example.com', summary: 'Office' },
            { ...HOME, email: 'home@example.com', summary: 'The family' },
          ],
          calendarWriteTarget: HOME,
        },
      },
    );
  });

  const save = (calendars: object[], writeTarget: object) =>
    PATCH(
      new Request('https://meet.redbtn.io/api/v0/profile', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          origin: 'https://meet.redbtn.io',
          cookie: `red_session=${jwt}`,
        },
        body: JSON.stringify({ calendarSelection: { calendars, writeTarget } }),
      }),
    );
  const stored = async () => {
    const now = await MeetHost.findById(host._id).lean();
    return {
      calendars: now!.calendarSelection.map((e) => [e.connectionId, e.calendarId, e.email, e.summary]),
      target: now!.calendarWriteTarget,
    };
  };

  it('keeps what is stored for the account that cannot be read, its own words included', async () => {
    const res = await save(
      [WORK, { connectionId: 'c-work', calendarId: 'Team' }, { ...HOME, summary: 'Something else' }],
      HOME,
    );
    expect(res.status).toBe(200);
    expect(await stored()).toMatchObject({
      calendars: [
        ['c-work', 'Office', 'work@example.com', 'Office'],
        ['c-work', 'Team', 'work@example.com', 'Team'],
        ['c-home', 'Family', 'home@example.com', 'The family'],
      ],
      target: HOME,
    });
  });

  it.each([
    { what: 'something new is ticked there', home: [HOME, { connectionId: 'c-home', calendarId: 'Sport' }] },
    { what: 'nothing is ticked there any more', home: [] },
  ])('changes nothing there, and saves the rest, when $what', async ({ home }) => {
    const res = await save([{ connectionId: 'c-work', calendarId: 'Team' }, ...home], HOME);
    expect(res.status).toBe(200);
    expect(await stored()).toMatchObject({
      calendars: [
        ['c-work', 'Team', 'work@example.com', 'Team'],
        ['c-home', 'Family', 'home@example.com', 'The family'],
      ],
      target: HOME,
    });
  });

  it('takes away all that is unticked on an account that can be read', async () => {
    gateway.accounts[1] = { ...gateway.accounts[1]!, broken: false };
    expect((await save([WORK], WORK)).status).toBe(200);
    expect((await stored()).calendars.map(([, id]) => id)).toEqual(['Office']);
  });

  it('refuses an account that is no longer linked, stored or not', async () => {
    gateway.accounts = gateway.accounts.slice(0, 1);
    expect((await save([WORK, HOME], WORK)).status).toBe(403);
  });

  it('refuses a stored calendar that is gone from an account that can be read', async () => {
    gateway.accounts[1] = { ...gateway.accounts[1]!, calendars: ['Sport'], broken: false };
    expect((await save([WORK, HOME], WORK)).status).toBe(400);
  });
});
