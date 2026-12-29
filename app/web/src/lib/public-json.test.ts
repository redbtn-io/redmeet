/**
 * Public JSON tests: what a client that draws its own screens
 * (the native app) reads without a session. The booking
 * profile, the booking confirmation, and the lobby data.
 *
 * Against a real MongoDB (TEST_MONGODB_URI, skips without it,
 * own database name like the other suites). LiveKit is pointed
 * at a dead local port, so room pre-create fails soft. Guest
 * branding has its own suite (branding.test.ts); here it is a
 * stub, because the only question is whether it is passed on.
 */
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { proxy } from '@/proxy';

const { guestBrand } = vi.hoisted(() => ({
  guestBrand: vi.fn<() => Promise<unknown>>(async () => null),
}));
vi.mock('@/lib/branding', () => ({ guestBrand }));

const TEST_URI = process.env.TEST_MONGODB_URI;

function ownDbUri(uri: string): string {
  const [base = '', query] = uri.split('?');
  const trimmed = base.replace(/\/[^/]*$/, '');
  return `${trimmed}/redmeet-public-json-test${query ? `?${query}` : ''}`;
}

const BRAND = {
  name: 'West Studio',
  accent: '#ab4523',
  background: '#fafafa',
  logo: '/api/public/jsonhost/logo?v=1',
};

describe('the public booking API needs no session', () => {
  it('lets a signed-out confirmation request through the proxy', async () => {
    const res = await proxy(
      new NextRequest('https://meet.example.org/api/public/bookings/65f000000000000000000001'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe.skipIf(!TEST_URI)('public JSON', () => {
  let mongoose: typeof import('mongoose').default;
  let rooms: typeof import('@/lib/rooms');
  let profileGET: typeof import('@/app/api/public/[user]/route').GET;
  let confirmationGET: typeof import('@/app/api/public/bookings/[id]/route').GET;
  let joinInfoGET: typeof import('@/app/api/public/bookings/[id]/join-info/route').GET;
  let MeetHost: typeof import('@/models/meet-host').MeetHost;
  let MeetType: typeof import('@/models/meet-type').MeetType;
  let MeetBooking: typeof import('@/models/meet-booking').MeetBooking;

  let host: import('mongoose').HydratedDocument<import('@/models/meet-host').MeetHostDoc>;
  let type: import('mongoose').HydratedDocument<import('@/models/meet-type').MeetTypeDoc>;

  async function makeBooking(fields: Record<string, unknown> = {}) {
    const start = new Date(Date.now() + 60 * 60 * 1000);
    return MeetBooking.create({
      hostId: host._id,
      meetTypeId: type._id,
      guestName: 'Json Guest',
      guestEmail: 'json.guest@example.com',
      start,
      end: new Date(start.getTime() + 30 * 60 * 1000),
      status: 'confirmed',
      ...fields,
    });
  }

  async function confirmation(id: string): Promise<{ res: Response; booking: Record<string, unknown> }> {
    const res = await confirmationGET(new Request('http://test.local/x'), {
      params: Promise.resolve({ id }),
    });
    const body = (await res.json()) as { booking?: Record<string, unknown> };
    return { res, booking: body.booking ?? {} };
  }

  beforeAll(async () => {
    process.env.MONGODB_URI = ownDbUri(TEST_URI!);
    process.env.LIVEKIT_URL = 'http://127.0.0.1:9';
    process.env.LIVEKIT_API_KEY = 'testkey';
    process.env.LIVEKIT_API_SECRET = 'test-secret-that-is-long-enough';
    mongoose = (await import('mongoose')).default;
    await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.dropDatabase();
    const config = await import('@/lib/config');
    config.resetConfig();
    rooms = await import('@/lib/rooms');
    ({ GET: profileGET } = await import('@/app/api/public/[user]/route'));
    ({ GET: confirmationGET } = await import('@/app/api/public/bookings/[id]/route'));
    ({ GET: joinInfoGET } = await import('@/app/api/public/bookings/[id]/join-info/route'));
    ({ MeetHost } = await import('@/models/meet-host'));
    ({ MeetType } = await import('@/models/meet-type'));
    ({ MeetBooking } = await import('@/models/meet-booking'));

    host = await MeetHost.create({
      ownerId: 'test-owner-json',
      ownerEmail: 'jsonhost@example.com',
      slug: 'jsonhost',
      displayName: 'Json Host',
      color: '#0ea5e9',
      timeZone: 'America/New_York',
    });
    type = await MeetType.create({
      hostId: host._id,
      slug: 'intro',
      name: 'Intro call',
      lengthMinutes: 30,
      active: true,
      sort: 0,
    });
    await MeetType.create({
      hostId: host._id,
      slug: 'recorded',
      name: 'Recorded call',
      lengthMinutes: 45,
      active: true,
      sort: 1,
      recordAutomatically: true,
    });
  }, 30000);

  afterAll(async () => {
    await mongoose?.disconnect();
  });

  it('the booking profile says which meetings record, and carries the branding', async () => {
    const profile = async () => {
      const res = await profileGET(new Request('http://test.local/api/public/jsonhost'), {
        params: Promise.resolve({ user: 'jsonhost' }),
      });
      return (await res.json()) as {
        brand: unknown;
        meetings: Array<{ link: string; willRecord: boolean }>;
      };
    };
    const plain = await profile();
    expect(plain.brand).toBeNull();
    expect(plain.meetings.map((m) => [m.link, m.willRecord])).toEqual([
      ['intro', false],
      ['recorded', true],
    ]);
    guestBrand.mockResolvedValueOnce(BRAND);
    expect((await profile()).brand).toEqual(BRAND);
  });

  it('the confirmation carries what the page shows, for the booking id alone', async () => {
    const made = await makeBooking({ recordAutomatically: true });
    await rooms.ensureBookingRoom(made, type);
    guestBrand.mockResolvedValueOnce(BRAND);
    const { res, booking } = await confirmation(String(made._id));
    expect(res.status).toBe(200);
    // It carries the guest's own join link, so nothing may keep it.
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(booking).toEqual({
      id: String(made._id),
      status: 'confirmed',
      meetingName: 'Intro call',
      hostName: 'Json Host',
      hostSlug: 'jsonhost',
      color: '#0ea5e9',
      brand: BRAND,
      guestName: 'Json Guest',
      start: made.start.toISOString(),
      end: made.end.toISOString(),
      timeZone: 'America/New_York',
      lengthMinutes: 30,
      willRecord: true,
      joinUrl: rooms.guestJoinUrlFor(made),
      opensAt: new Date(made.start.getTime() - 5 * 60 * 1000).toISOString(),
    });
    expect(JSON.stringify(booking)).not.toContain(made.hostJoinToken);
  });

  it('a cancelled booking has no join link', async () => {
    const made = await makeBooking({ status: 'cancelled' });
    const { res, booking } = await confirmation(String(made._id));
    expect(res.status).toBe(200);
    expect(booking.status).toBe('cancelled');
    expect(booking.joinUrl).toBeNull();
  });

  it('a booking from before rooms gets its link here, and none when the stamp fails', async () => {
    const made = await makeBooking();
    const save = vi
      .spyOn(MeetBooking.prototype, 'save')
      .mockRejectedValueOnce(new Error('database went away'));
    const failed = await confirmation(String(made._id));
    save.mockRestore();
    expect(failed.res.status).toBe(200);
    expect(failed.booking.joinUrl).toBeNull();

    const { booking } = await confirmation(String(made._id));
    const stored = await MeetBooking.findById(made._id);
    expect(stored!.guestJoinToken).toBeTruthy();
    expect(booking.joinUrl).toBe(rooms.guestJoinUrlFor(stored!));
  });

  it('404s for a malformed id, an unknown id, and an instant meeting', async () => {
    const instant = await makeBooking({ kind: 'instant', status: 'instant', meetTypeId: undefined });
    for (const id of ['nope', '65f000000000000000000001', String(instant._id)]) {
      expect((await confirmation(id)).res.status).toBe(404);
    }
  });

  it('the lobby data carries the zone, the colour and the branding', async () => {
    const made = await makeBooking();
    await rooms.ensureBookingRoom(made, type);
    guestBrand.mockResolvedValueOnce(BRAND);
    const res = await joinInfoGET(
      new Request(`http://test.local/x?t=${made.guestJoinToken}`),
      { params: Promise.resolve({ id: String(made._id) }) },
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.timeZone).toBe('America/New_York');
    expect(body.color).toBe('#0ea5e9');
    expect(body.brand).toEqual(BRAND);
  });

  it('a refused join link says how to dress the refusal, and nothing about the meeting', async () => {
    const made = await makeBooking();
    await rooms.ensureBookingRoom(made, type);
    guestBrand.mockResolvedValueOnce(BRAND);
    const res = await joinInfoGET(new Request('http://test.local/x?t=wrong'), {
      params: Promise.resolve({ id: String(made._id) }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'That join link is not valid',
      code: 'bad_token',
      kind: 'booked',
      brand: BRAND,
    });
  });
});
