/**
 * Changing and deleting a meeting type, through the real routes.
 *
 * Integration tests against a real MongoDB (TEST_MONGODB_URI,
 * skips without it, own database names like the other suites).
 * A booking reads its meeting type for as long as it exists, so
 * deleting a type must take it away from everyone except the
 * guests who already booked it. LiveKit is pointed at a dead
 * local port, and the host has no calendar, so nothing here
 * calls out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { meetingTypeInputSchema, meetingTypePatchSchema, profilePatchSchema } from '@redmeet/core';

const TEST_URI = process.env.TEST_MONGODB_URI;

function ownDbUri(uri: string, name: string): string {
  const [base = '', query] = uri.split('?');
  const trimmed = base.replace(/\/[^/]*$/, '');
  return `${trimmed}/${name}${query ? `?${query}` : ''}`;
}

describe('defaults', () => {
  it('stay out of a change', () => {
    expect(meetingTypePatchSchema.parse({})).toStrictEqual({});
    expect(meetingTypePatchSchema.parse({ recordAutomatically: true })).toStrictEqual({
      recordAutomatically: true,
    });
    expect(profilePatchSchema.parse({})).toStrictEqual({});
  });

  it('are given to a new meeting type', () => {
    expect(meetingTypeInputSchema.parse({ slug: 'intro', name: 'Intro call' })).toStrictEqual({
      slug: 'intro',
      name: 'Intro call',
      description: '',
      lengthMinutes: 30,
      active: true,
      entryMode: 'open',
    });
  });
});

describe.skipIf(!TEST_URI)('changing and deleting a meeting type', () => {
  let mongoose: typeof import('mongoose').default;
  let rooms: typeof import('@/lib/rooms');
  let typesRoute: typeof import('@/app/api/v0/meeting-types/route');
  let typeRoute: typeof import('@/app/api/v0/meeting-types/[id]/route');
  let agendaGET: typeof import('@/app/api/v0/bookings/route').GET;
  let profileGET: typeof import('@/app/api/public/[user]/route').GET;
  let availabilityGET: typeof import('@/app/api/public/[user]/[meeting]/availability/route').GET;
  let joinInfoGET: typeof import('@/app/api/public/bookings/[id]/join-info/route').GET;
  let MeetType: typeof import('@/models/meet-type').MeetType;
  let MeetBooking: typeof import('@/models/meet-booking').MeetBooking;

  let host: import('mongoose').HydratedDocument<import('@/models/meet-host').MeetHostDoc>;
  let jwt: string;

  beforeAll(async () => {
    process.env.MONGODB_URI = ownDbUri(TEST_URI!, 'redmeet-types-test');
    process.env.AUTH_MONGODB_URI = ownDbUri(TEST_URI!, 'redmeet-types-auth-test');
    process.env.JWT_SECRET = 'types-test-jwt-secret-that-is-long-enough';
    process.env.REDMEET_DEFAULT_BRAND_ID = 'redbtn';
    // Vitest defines BASE_URL as "/"; redauth resolves it as a URL.
    process.env.BASE_URL = 'https://meet.redbtn.io';
    process.env.LIVEKIT_URL = 'http://127.0.0.1:9';
    process.env.LIVEKIT_API_KEY = 'testkey';
    process.env.LIVEKIT_API_SECRET = 'test-secret-that-is-long-enough';
    mongoose = (await import('mongoose')).default;
    await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.dropDatabase();
    (await import('@/lib/config')).resetConfig();
    const session = await import('@/lib/session');
    session.resetAuth();
    rooms = await import('@/lib/rooms');
    typesRoute = await import('@/app/api/v0/meeting-types/route');
    typeRoute = await import('@/app/api/v0/meeting-types/[id]/route');
    ({ GET: agendaGET } = await import('@/app/api/v0/bookings/route'));
    ({ GET: profileGET } = await import('@/app/api/public/[user]/route'));
    ({ GET: availabilityGET } = await import('@/app/api/public/[user]/[meeting]/availability/route'));
    ({ GET: joinInfoGET } = await import('@/app/api/public/bookings/[id]/join-info/route'));
    const { MeetHost } = await import('@/models/meet-host');
    ({ MeetType } = await import('@/models/meet-type'));
    ({ MeetBooking } = await import('@/models/meet-booking'));
    // The slug can only be reused if the index agrees.
    await MeetType.createIndexes();

    host = await MeetHost.create({
      ownerId: 'types-test-owner',
      ownerEmail: 'typeshost@example.com',
      slug: 'typeshost',
      displayName: 'Types Host',
      timeZone: 'America/New_York',
    });
    ({ jwt } = await session.getAuth().createSessionWithDevice(
      { userId: 'types-test-owner', email: 'typeshost@example.com', accountLevel: 4 },
      { userAgent: 'vitest' },
    ));
  }, 30000);

  afterAll(async () => {
    await mongoose?.disconnect();
  });

  function asHost(method = 'GET', body?: unknown): Request {
    return new Request('http://test.local/x', {
      method,
      headers: {
        cookie: `red_session=${jwt}`,
        origin: 'http://test.local',
        'content-type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  const byId = (id: unknown) => ({ params: Promise.resolve({ id: String(id) }) });

  const newType = (slug: string, name: string) =>
    typesRoute.POST(asHost('POST', { slug, name, description: '', lengthMinutes: 30 }));

  async function listed(): Promise<string[]> {
    const res = await typesRoute.GET(asHost());
    return ((await res.json()) as { meetingTypes: Array<{ slug: string }> }).meetingTypes.map((t) => t.slug);
  }

  async function offered(): Promise<string[]> {
    const res = await profileGET(new Request('http://test.local/x'), {
      params: Promise.resolve({ user: 'typeshost' }),
    });
    return ((await res.json()) as { meetings: Array<{ link: string }> }).meetings.map((m) => m.link);
  }

  it('keeps working for the guest who booked it, and is gone for everyone else', async () => {
    expect((await newType('intro', 'Intro call')).status).toBe(201);
    const type = (await MeetType.findOne({ hostId: host._id, slug: 'intro' }))!;
    const start = new Date(Date.now() + 60 * 60 * 1000);
    const booking = await MeetBooking.create({
      hostId: host._id,
      meetTypeId: type._id,
      guestName: 'Booked Guest',
      guestEmail: 'booked@example.com',
      start,
      end: new Date(start.getTime() + 30 * 60 * 1000),
      status: 'pending_calendar',
    });
    await rooms.ensureBookingRoom(booking, type);

    expect((await typeRoute.DELETE(asHost('DELETE'), byId(type._id))).status).toBe(200);

    // The guest's link and the host's agenda still know the meeting.
    const info = await joinInfoGET(
      new Request(`http://test.local/x?t=${booking.guestJoinToken}`),
      byId(booking._id),
    );
    expect(info.status).toBe(200);
    expect(((await info.json()) as { meetingName: string }).meetingName).toBe('Intro call');
    const agenda = (await (await agendaGET(asHost())).json()) as {
      bookings: Array<{ meetingName: string; meetingSlug: string }>;
    };
    expect(agenda.bookings).toMatchObject([{ meetingName: 'Intro call', meetingSlug: '' }]);

    // Nobody can find it, book it, change it or delete it again.
    expect(await listed()).toEqual([]);
    expect(await offered()).toEqual([]);
    const slots = await availabilityGET(new Request('http://test.local/x?date=2027-01-05'), {
      params: Promise.resolve({ user: 'typeshost', meeting: 'intro' }),
    });
    expect(slots.status).toBe(404);
    expect((await typeRoute.PATCH(asHost('PATCH', { active: true }), byId(type._id))).status).toBe(404);
    expect((await typeRoute.DELETE(asHost('DELETE'), byId(type._id))).status).toBe(404);

    // Its link is free for a new type, and that one is its own type.
    expect((await newType('intro', 'New intro')).status).toBe(201);
    expect(await listed()).toEqual(['intro']);
    expect(await offered()).toEqual(['intro']);
  });

  it('is removed outright when nobody booked it', async () => {
    expect((await newType('unused', 'Unused call')).status).toBe(201);
    const type = (await MeetType.findOne({ hostId: host._id, slug: 'unused' }))!;
    expect((await typeRoute.DELETE(asHost('DELETE'), byId(type._id))).status).toBe(200);
    expect(await MeetType.exists({ _id: type._id })).toBeNull();
  });

  it('keeps every setting that a change does not name', async () => {
    const kept = {
      description: 'An hour on your plan',
      lengthMinutes: 60,
      active: false,
      entryMode: 'waiting_room',
    };
    const made = await typesRoute.POST(asHost('POST', { slug: 'consult', name: 'Consult', ...kept }));
    const { meetingType } = (await made.json()) as { meetingType: { id: string } };

    const res = await typeRoute.PATCH(asHost('PATCH', { participantLimit: 4 }), byId(meetingType.id));
    expect(res.status).toBe(200);
    expect(await MeetType.findById(meetingType.id).lean()).toMatchObject({ ...kept, participantLimit: 4 });
  });
});
