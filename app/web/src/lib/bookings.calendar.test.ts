/**
 * Calendar write path tests (Epic 0, features 0.2 and 0.3 host side).
 *
 * Integration tests against a real MongoDB (TEST_MONGODB_URI, skips
 * without it) and a STUB MCP gateway: a local HTTP server speaking
 * just enough of the gateway's JSON-RPC to answer freebusy, insert,
 * and delete. The stub's insert can be flipped between success and
 * failure, which is what lets these tests prove the failure path:
 * a failed write holds the slot, a retry lands the invite, the
 * reconciliation sweep rescues a stale failure, and host cancel
 * deletes the event.
 */
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { weekdayAhead } from '../../test/weekday';

const TEST_URI = process.env.TEST_MONGODB_URI;

describe.skipIf(!TEST_URI)('calendar write, retry, reconcile, cancel', () => {
  let mongoose: typeof import('mongoose').default;
  let bookings: typeof import('@/lib/bookings');
  let reconcile: typeof import('@/lib/reconcile');
  let MeetHost: typeof import('@/models/meet-host').MeetHost;
  let MeetType: typeof import('@/models/meet-type').MeetType;
  let MeetBooking: typeof import('@/models/meet-booking').MeetBooking;

  let host: import('mongoose').HydratedDocument<import('@/models/meet-host').MeetHostDoc>;
  let type: import('@/models/meet-type').MeetTypeDoc;
  let date: string;

  let server: Server;
  let insertFails = false;
  /** An insert is answered once this is. */
  let insertWaits: Promise<unknown> = Promise.resolve();
  let insertCount = 0;
  const insertArgs: Array<Record<string, unknown>> = [];
  const deletedEvents: Array<{ connectionId: string; calendarId: string; eventId: string }> = [];

  function startStubGateway(): Promise<string> {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        let msg: { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, string> } };
        try {
          msg = JSON.parse(body);
        } catch {
          res.writeHead(400).end();
          return;
        }
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('mcp-session-id', 'stub-session');
        if (msg.method === 'initialize') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stub', version: '0' } },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          const tool = msg.params?.name;
          const reply = (payload: unknown, isError = false) =>
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { isError, content: [{ type: 'text', text: JSON.stringify(payload) }] },
              }),
            );
          if (tool === 'gcal_freebusy_query') return reply({ calendars: {} });
          if (tool === 'gcal_events_insert') {
            insertCount += 1;
            insertArgs.push((msg.params?.arguments ?? {}) as Record<string, unknown>);
            await insertWaits;
            if (insertFails) return reply({ message: 'stub insert failure' }, true);
            return reply({ id: `evt-${insertCount}` });
          }
          if (tool === 'gcal_events_delete') {
            deletedEvents.push({
              connectionId: String(req.headers['x-redbtn-connection-id'] ?? ''),
              calendarId: String(msg.params?.arguments?.calendarId ?? ''),
              eventId: String(msg.params?.arguments?.eventId ?? ''),
            });
            return reply({});
          }
          return reply({ message: `unknown tool ${tool}` }, true);
        }
        res.writeHead(404).end();
      });
    });
    return new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        resolve(`http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`);
      });
    });
  }

  beforeAll(async () => {
    process.env.MONGODB_URI = TEST_URI!;
    process.env.REDMEET_ENCRYPTION_KEY = 'ab'.repeat(32);
    // Vitest defines BASE_URL as "/" (the Vite built-in), which
    // would make room URLs relative. Pin the origin the calendar
    // payload assertions expect.
    process.env.BASE_URL = 'https://meet.redbtn.io';
    const gatewayUrl = await startStubGateway();
    process.env.MCP_GATEWAY_URL = gatewayUrl;
    const { resetConfig } = await import('@/lib/config');
    resetConfig();

    mongoose = (await import('mongoose')).default;
    await mongoose.connect(TEST_URI!);
    await mongoose.connection.dropDatabase();
    bookings = await import('@/lib/bookings');
    reconcile = await import('@/lib/reconcile');
    ({ MeetHost } = await import('@/models/meet-host'));
    ({ MeetType } = await import('@/models/meet-type'));
    ({ MeetBooking } = await import('@/models/meet-booking'));
    await MeetBooking.createIndexes();

    const { sealSecret, credentialAad } = await import('@/lib/secrets');
    host = await MeetHost.create({
      ownerId: 'test-owner-2',
      ownerEmail: 'host2@example.com',
      slug: 'calhost',
      displayName: 'Calendar Host',
      timeZone: 'America/New_York',
    });
    host.gatewayCredential = sealSecret('fake-host-token', credentialAad(String(host._id)));
    host.calendarSelection = [
      { connectionId: 'conn-1', calendarId: 'cal-1', email: 'host2@example.com', summary: 'Main' },
    ];
    host.calendarWriteTarget = { connectionId: 'conn-1', calendarId: 'cal-1' };
    host.googleConnectionId = 'conn-1';
    await host.save();

    type = await MeetType.create({
      hostId: host._id,
      slug: 'intro',
      name: 'Intro call',
      lengthMinutes: 30,
      active: true,
      sort: 0,
    });

    date = weekdayAhead(5);
  }, 30000);

  afterAll(async () => {
    await mongoose?.disconnect();
    server?.close();
  });

  async function firstFreeLabel(): Promise<string> {
    const { slots } = await bookings.availabilityFor(host, type, date);
    expect(slots.length).toBeGreaterThan(0);
    return slots[0]!.label;
  }

  const inputFor = (label: string, name: string) => ({
    date,
    time: label,
    name,
    email: `${name.toLowerCase().replace(/\s/g, '.')}@example.com`,
    phone: '',
    comments: '',
  });

  it('confirms the booking when the calendar write lands', async () => {
    insertFails = false;
    const label = await firstFreeLabel();
    const booking = await bookings.createBooking(host, type, inputFor(label, 'Happy Guest'));
    expect(booking.status).toBe('confirmed');
    expect(booking.calendarEventId).toMatch(/^evt-/);
    expect(booking.calendarAttempts).toBe(1);
  }, 30000);

  it('carries the guest join link in the calendar event (Epic 2, feature 2.3)', async () => {
    insertFails = false;
    const label = await firstFreeLabel();
    const booking = await bookings.createBooking(host, type, inputFor(label, 'Linked Guest'));
    expect(booking.status).toBe('confirmed');
    expect(booking.guestJoinToken).toBeTruthy();

    // BASE_URL is pinned to the production origin in beforeAll.
    const expected = `https://meet.redbtn.io/join/${String(booking._id)}?t=${booking.guestJoinToken}`;
    const args = insertArgs[insertArgs.length - 1]!;
    // Location is the link itself, not the old hardcoded 'Virtual'.
    expect(args.location).toBe(expected);
    // The description carries a Join line, so the link survives
    // in the invite email body even if a client hides location.
    expect(String(args.description)).toContain(`Join: ${expected}`);
    // And the link is stored on the event's private properties.
    const priv = (
      args.extendedProperties as { private: Record<string, string> }
    ).private;
    expect(priv.joinUrl).toBe(expected);
    expect(priv.bookedVia).toBe('redmeet');
    // The HOST join token never reaches the calendar payload.
    expect(JSON.stringify(args)).not.toContain(booking.hostJoinToken);
  }, 30000);

  it('stamps auto record from the type and says so in the calendar event (Epic 9)', async () => {
    insertFails = false;
    const recType = await MeetType.create({
      hostId: host._id,
      slug: 'recorded-intro',
      name: 'Recorded intro',
      lengthMinutes: 30,
      active: true,
      sort: 1,
      recordAutomatically: true,
    });
    const { slots } = await bookings.availabilityFor(host, recType, date);
    expect(slots.length).toBeGreaterThan(0);
    const booking = await bookings.createBooking(
      host,
      recType,
      inputFor(slots[0]!.label, 'Recorded Guest'),
    );
    expect(booking.status).toBe('confirmed');
    // The booking carries the resolved setting from its type,
    // stamped at booking time.
    expect(booking.recordAutomatically).toBe(true);
    const recArgs = insertArgs[insertArgs.length - 1]!;
    expect(String(recArgs.description)).toContain('This meeting will be recorded.');

    // A booking of a type without the setting says nothing
    // about recording, and carries the flag off.
    const label = await firstFreeLabel();
    const plain = await bookings.createBooking(host, type, inputFor(label, 'Plain Guest'));
    expect(plain.recordAutomatically).toBe(false);
    const plainArgs = insertArgs[insertArgs.length - 1]!;
    expect(String(plainArgs.description)).not.toContain('will be recorded');
  }, 30000);

  describe('a booking that is sent again because its answer got lost', () => {
    const book = async (input: object) => {
      const { POST } = await import('@/app/api/public/[user]/[meeting]/book/route');
      const res = await POST(
        new Request('https://meet.redbtn.io/x', { method: 'POST', body: JSON.stringify(input) }),
        { params: Promise.resolve({ user: host.slug, meeting: type.slug }) },
      );
      const body = (await res.json()) as { booking?: { id: string; status: string }; code?: string };
      return { status: res.status, ...body };
    };

    it('gets the true answer, also while the first is still at it', async () => {
      const input = { ...inputFor(await firstFreeLabel(), 'Guest Again'), attempt: 'an-attempt-of-guest-again' };
      const before = insertCount;
      let written = () => {};
      insertWaits = new Promise<void>((go) => (written = go));
      const first = book(input);
      while (insertCount === before) await new Promise((r) => setTimeout(r, 10));
      const second = book(input);
      await new Promise((r) => setTimeout(r, 400));
      written();
      const answers = await Promise.all([first, second]);
      expect(answers.map((a) => [a.status, a.booking?.status])).toEqual([[201, 'confirmed'], [201, 'confirmed']]);
      expect(answers[1]!.booking!.id).toBe(answers[0]!.booking!.id);
      expect((await book(input)).booking!.id).toBe(answers[0]!.booking!.id);
      expect(insertCount - before).toBe(1);
    });

    it('is refused when the time is somebody else\'s', async () => {
      const input = inputFor(await firstFreeLabel(), 'Guest First');
      expect((await book({ ...input, attempt: 'an-attempt-of-guest-first' })).status).toBe(201);
      const other = { ...input, name: 'Guest Other', attempt: 'an-attempt-of-guest-other' };
      expect(await book(other)).toMatchObject({ status: 409, code: 'slot_unavailable' });
      expect(await book({ ...other, attempt: undefined })).toMatchObject({ status: 409 });
      expect((await book({ ...other, attempt: 'short' })).status).toBe(400);
    });
  });

  it('holds the slot on failure and lands the invite on manual retry', async () => {
    insertFails = true;
    const label = await firstFreeLabel();
    const booking = await bookings.createBooking(host, type, inputFor(label, 'Unlucky Guest'));
    expect(booking.status).toBe('calendar_failed');
    expect(booking.calendarAttempts).toBe(1);

    // The failed booking still blocks its slot.
    await expect(
      bookings.createBooking(host, type, inputFor(label, 'Second Guest')),
    ).rejects.toBeInstanceOf(bookings.BookingConflictError);

    insertFails = false;
    const retried = await bookings.retryBookingCalendar(host, booking);
    expect(retried.status).toBe('confirmed');
    expect(retried.calendarEventId).toMatch(/^evt-/);
    expect(retried.calendarAttempts).toBe(2);
  }, 30000);

  it('still lands the invite for a booking whose meeting type was deleted', async () => {
    const doomed = await MeetType.create({
      hostId: host._id,
      slug: 'doomed',
      name: 'Doomed call',
      lengthMinutes: 30,
      active: true,
      sort: 2,
    });
    insertFails = true;
    const { slots } = await bookings.availabilityFor(host, doomed, date);
    const booking = await bookings.createBooking(host, doomed, inputFor(slots[0]!.label, 'Late Guest'));
    expect(booking.status).toBe('calendar_failed');
    // What the delete route does to a type with bookings.
    const slug = `deleted-${String(doomed._id)}`;
    await MeetType.updateOne({ _id: doomed._id }, { $set: { active: false, deletedAt: new Date(), slug } });

    insertFails = false;
    const retried = await bookings.retryBookingCalendar(host, booking);
    expect(retried.status).toBe('confirmed');
    const args = insertArgs[insertArgs.length - 1]!;
    expect(args.summary).toBe('Doomed call with Late Guest');
    // The type's page is gone, so the invite names the host's.
    expect(String(args.description)).toContain('(https://meet.redbtn.io/calhost)');
  }, 30000);

  it('reconciliation rescues a stale failed booking and respects the attempt cap', async () => {
    insertFails = true;
    const label = await firstFreeLabel();
    const booking = await bookings.createBooking(host, type, inputFor(label, 'Stale Guest'));
    expect(booking.status).toBe('calendar_failed');
    // Age it past the sweep's 15 minute threshold.
    await MeetBooking.collection.updateOne(
      { _id: booking._id },
      { $set: { updatedAt: new Date(Date.now() - 20 * 60 * 1000) } },
    );
    insertFails = false;
    await reconcile.reconcileFailedBookings();
    const rescued = await MeetBooking.findById(booking._id);
    expect(rescued?.status).toBe('confirmed');

    // A booking at the attempt cap is left alone by the sweep.
    insertFails = true;
    const label2 = await firstFreeLabel();
    const capped = await bookings.createBooking(host, type, inputFor(label2, 'Capped Guest'));
    await MeetBooking.collection.updateOne(
      { _id: capped._id },
      {
        $set: {
          calendarAttempts: bookings.MAX_AUTO_CALENDAR_ATTEMPTS,
          updatedAt: new Date(Date.now() - 20 * 60 * 1000),
        },
      },
    );
    insertFails = false;
    const insertsBefore = insertCount;
    await reconcile.reconcileFailedBookings();
    const after = await MeetBooking.findById(capped._id);
    expect(after?.status).toBe('calendar_failed');
    expect(insertCount).toBe(insertsBefore);
  }, 30000);

  it('host cancel deletes the calendar event and frees the slot', async () => {
    insertFails = false;
    const label = await firstFreeLabel();
    const booking = await bookings.createBooking(host, type, inputFor(label, 'Leaving Guest'));
    expect(booking.status).toBe('confirmed');
    const eventId = booking.calendarEventId!;

    const { calendarRemoved } = await bookings.cancelBooking(host, booking);
    expect(calendarRemoved).toBe(true);
    expect(deletedEvents).toContainEqual({ connectionId: 'conn-1', calendarId: 'cal-1', eventId });
    const reloaded = await MeetBooking.findById(booking._id);
    expect(reloaded?.status).toBe('cancelled');

    const rebooked = await bookings.createBooking(host, type, inputFor(label, 'New Guest'));
    expect(rebooked.status).toBe('confirmed');
  }, 30000);

  it('host cancel deletes the event through the account that created it', async () => {
    insertFails = false;
    const booking = await bookings.createBooking(host, type, inputFor(await firstFreeLabel(), 'Moved Guest'));
    const older = await bookings.createBooking(host, type, inputFor(await firstFreeLabel(), 'Older Guest'));
    // A booking from before the connection was stored.
    await MeetBooking.collection.updateOne({ _id: older._id }, { $unset: { calendarConnectionId: '' } });

    // The host has since moved their bookings to another account.
    host.calendarSelection = [
      { connectionId: 'conn-2', calendarId: 'cal-2', email: 'other@example.com', summary: 'Other' },
    ];
    host.calendarWriteTarget = { connectionId: 'conn-2', calendarId: 'cal-2' };

    await bookings.cancelBooking(host, booking);
    expect(deletedEvents[deletedEvents.length - 1]).toEqual({
      connectionId: 'conn-1',
      calendarId: 'cal-1',
      eventId: booking.calendarEventId,
    });
    // Without a stored connection, the current one is still the best guess.
    await bookings.cancelBooking(host, (await MeetBooking.findById(older._id))!);
    expect(deletedEvents[deletedEvents.length - 1]).toEqual({
      connectionId: 'conn-2',
      calendarId: 'cal-1',
      eventId: older.calendarEventId,
    });
  }, 30000);
});
