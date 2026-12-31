import { randomUUID } from 'node:crypto';

import { RoomServiceClient } from 'livekit-server-sdk';
import mongoose, { type HydratedDocument } from 'mongoose';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { inject } from 'vitest';

import type { MeetHostDoc } from '@/models/meet-host';

import { Gateway, type Account } from './gateway';
import { MediaGate } from './media-gate';
import { appEnv, E2E, type Ports } from './settings';

/** Long enough for `next dev` to compile what is asked for the first time, on a busy machine too. */
const PATIENCE_MS = 60_000;

/** Everything a browser test plays on: the app, its database, LiveKit and a browser. */
export class Stage {
  private constructor(
    readonly ports: Ports,
    readonly browser: Browser,
    readonly media: MediaGate,
    readonly calendars: Gateway,
    /** Asks the LiveKit server itself, past the gate. */
    readonly liveKit: RoomServiceClient,
  ) {
    this.url = `http://localhost:${ports.app}`;
  }

  readonly url: string;

  static async open(): Promise<Stage> {
    const ports = inject('ports');
    // The app's own modules seed the database, so they need its settings.
    Object.assign(process.env, appEnv(ports));
    const media = await MediaGate.listen(ports.media);
    const calendars = await Gateway.listen(ports.gateway);
    await mongoose.connect(process.env.MONGODB_URI!);
    const browser = await chromium.launch({
      executablePath: process.env.TEST_CHROMIUM || undefined,
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--enable-unsafe-swiftshader',
        '--disable-dev-shm-usage',
      ],
    });
    const liveKit = new RoomServiceClient(E2E.liveKitUrl!, E2E.liveKitKey, E2E.liveKitSecret);
    return new Stage(ports, browser, media, calendars, liveKit);
  }

  async close(): Promise<void> {
    await this.browser.close();
    await this.media.close();
    await this.calendars.close();
    await mongoose.disconnect();
  }

  /** A browser of its own, with nothing but this machine in reach. */
  async context(): Promise<BrowserContext> {
    const context = await this.browser.newContext({ locale: 'en-US', timezoneId: 'America/New_York' });
    await context.route(
      (url) => /^https?:$/.test(url.protocol) && url.hostname !== 'localhost',
      (route) => route.abort(),
    );
    await context.addInitScript(watchDevices);
    context.setDefaultTimeout(PATIENCE_MS);
    return context;
  }

  /** The first visit compiles a page, which is not for a test's time to pay. */
  async warm(...paths: string[]): Promise<void> {
    const { jwt } = await this.host();
    for (const path of paths) {
      await fetch(this.url + path, {
        headers: { cookie: `red_session=${jwt}` },
        signal: AbortSignal.timeout(150_000),
      });
    }
  }

  /** A new host, with the meeting type and the session a test needs. */
  async host(name = 'Test Host') {
    const { ensureHost } = await import('@/lib/hosts');
    const { getAuth } = await import('@/lib/session');
    const userId = String(new mongoose.Types.ObjectId());
    const user = { userId, email: `h${randomUUID().slice(0, 8)}@example.com`, accountLevel: 4 };
    const { jwt, sessionId } = (await getAuth().createSessionWithDevice(user, {
      userAgent: 'e2e',
    })) as { jwt: string; sessionId?: string };
    const host = await ensureHost({ ...user, sid: sessionId ?? '' });
    host.displayName = name;
    await host.save();
    return { host, jwt };
  }

  async givePremium(host: HydratedDocument<MeetHostDoc>): Promise<void> {
    const { getAuth } = await import('@/lib/session');
    const { getUserModel } = await import('@redbtn/redauth');
    await getUserModel(await getAuth().getConnection()).collection.updateOne(
      { _id: new mongoose.Types.ObjectId(host.ownerId) },
      {
        $set: {
          email: host.ownerEmail,
          entitlements: [{ product: 'redmeet', key: 'redmeet.premium', status: 'active' }],
        },
      },
      { upsert: true },
    );
  }

  /** Connects the host's calendar: these accounts, with these calendars ticked, as [account, calendar]. */
  async connectCalendars(host: HydratedDocument<MeetHostDoc>, accounts: Account[], ticked: [number, string][]) {
    const { sealSecret, credentialAad } = await import('@/lib/secrets');
    this.calendars.accounts = accounts;
    const pairs = ticked.map(([i, calendarId]) => ({ connectionId: accounts[i]!.connectionId, calendarId }));
    host.gatewayCredential = sealSecret(`token-${host._id}`, credentialAad(String(host._id)));
    host.googleConnectionId = accounts[0]!.connectionId;
    host.googleConnectionEmail = accounts[0]!.email;
    host.calendarSelection = pairs.map((pair, i) => ({
      ...pair, email: accounts[ticked[i]![0]]!.email, summary: pair.calendarId,
    }));
    host.calendarWriteTarget = pairs[0]!;
    await host.save();
  }

  async signIn(context: BrowserContext, jwt: string): Promise<void> {
    await context.addCookies([{ name: 'red_session', value: jwt, url: this.url }]);
  }

  /** One call to the app's API, signed in as the host. */
  async api(jwt: string, path: string, body: unknown): Promise<Response> {
    return fetch(`${this.url}/api/v0/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: this.url, cookie: `red_session=${jwt}` },
      body: JSON.stringify(body),
    });
  }

  /** An instant meeting that is open now. */
  async meeting(host: HydratedDocument<MeetHostDoc>, entryMode: 'open' | 'waiting_room' = 'open') {
    const { createInstantMeeting } = await import('@/lib/instant');
    const meeting = await createInstantMeeting(host, { title: 'Test meeting', entryMode });
    return { id: String(meeting._id), room: meeting.roomId!, guestLink: `${this.url}/join/${meeting._id}?t=${meeting.guestJoinToken}` };
  }

  /** A booked meeting whose planned end is `ends` ms from now and whose room closes `closes` ms from now. */
  async booking(host: HydratedDocument<MeetHostDoc>, { ends, closes }: { ends: number; closes: number }) {
    const { MeetBooking } = await import('@/models/meet-booking');
    const { MeetType } = await import('@/models/meet-type');
    const { ensureBookingRoom } = await import('@/lib/rooms');
    const type = await MeetType.findOne({ hostId: host._id });
    const end = new Date(Date.now() + ends);
    const booking = await MeetBooking.create({
      hostId: host._id,
      meetTypeId: type!._id,
      guestName: `Guest ${randomUUID().slice(0, 6)}`,
      guestEmail: 'guest@example.com',
      start: new Date(end.getTime() - 30 * 60_000),
      end,
      status: 'confirmed',
    });
    await ensureBookingRoom(booking, type!);
    booking.roomExpiresAt = new Date(Date.now() + closes);
    await booking.save();
    return {
      id: String(booking._id),
      room: booking.roomId!,
      guestName: booking.guestName,
      guestLink: `${this.url}/join/${booking._id}?t=${booking.guestJoinToken}`,
    };
  }

  /** The people LiveKit has in a room, by identity, with how many tracks each publishes. */
  async inRoom(room: string): Promise<Map<string, number>> {
    const people = await this.liveKit.listParticipants(room).catch(() => []);
    return new Map(people.map((p) => [p.identity, p.tracks.length]));
  }
}

declare global {
  interface Window {
    devices: {
      /** Every camera, microphone and screen track the page was ever given, copies too. */
      given: MediaStreamTrack[];
      /** Requests of this kind (audio, video, audio+video, screen) wait until `release`. */
      hold: string | null;
      waiting: number;
      release: () => void;
    };
  }
}

/** Runs in the page before its own scripts: who asks for a device, and what became of it. */
function watchDevices(): void {
  let open: (() => void)[] = [];
  const devices: Window['devices'] = {
    given: [],
    hold: null,
    waiting: 0,
    release() {
      devices.hold = null;
      devices.waiting = 0;
      open.forEach((go) => go());
      open = [];
    },
  };
  window.devices = devices;
  if (!navigator.mediaDevices) return;
  const give = async (kind: string, from: () => MediaStream | Promise<MediaStream>) => {
    if (devices.hold === kind) {
      devices.waiting += 1;
      await new Promise<void>((go) => open.push(go));
    }
    const stream = await from();
    devices.given.push(...stream.getTracks());
    return stream;
  };
  const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (wanted) =>
    give([wanted?.audio && 'audio', wanted?.video && 'video'].filter(Boolean).join('+'), () =>
      ask(wanted),
    );
  // A browser without a window has no screen to share: a picture stands in for it.
  navigator.mediaDevices.getDisplayMedia = () =>
    give('screen', () => {
      const canvas = document.createElement('canvas');
      const picture = canvas.getContext('2d')!;
      setInterval(() => picture.fillRect(0, 0, Math.random() * 300, 150), 100);
      return canvas.captureStream(10);
    });
  const copy = MediaStreamTrack.prototype.clone;
  MediaStreamTrack.prototype.clone = function clone() {
    const track = copy.call(this);
    if (devices.given.includes(this)) devices.given.push(track);
    return track;
  };
}

/** The devices that are on: what the browser's own camera and microphone light shows. */
export function devicesOn(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    window.devices.given.filter((t) => t.readyState === 'live').map((t) => t.kind),
  );
}

export async function until(what: string, done: () => unknown, ms = PATIENCE_MS): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
