/**
 * Leaving while the page says "Connecting" (a click on the logo is enough:
 * it takes the lobby away and leaves the page's scripts running). Whatever
 * the join was waiting for at that moment comes afterwards, and must not
 * put the person into the meeting, or leave a camera or microphone on.
 */
import type { Page, Route } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { devicesOn, pause, Stage, until } from './stage';

/** How long to watch after everything the join waited for has come. */
const WATCH_MS = 5000;

interface Scene {
  stage: Stage;
  page: Page;
}

interface Step {
  name: string;
  /** Before the Join button is pressed. */
  prepare: (scene: Scene) => Promise<unknown> | unknown;
  /** Resolves once the join waits at this step. */
  reached: (scene: Scene) => Promise<unknown>;
  /** Lets go of what it waited for. */
  release: (scene: Scene) => Promise<unknown> | unknown;
  blur?: boolean;
  /** The host joins, and not a guest. */
  asHost?: boolean;
}

const held: Route[] = [];
const holdRequests = (pattern: RegExp) => (scene: Scene) =>
  scene.page.route(pattern, (route) => void held.push(route));
const letRequestsGo = async (scene: Scene) => {
  await scene.page.unrouteAll();
  await Promise.all(held.splice(0).map((route) => route.continue().catch(() => undefined)));
};
const holdDevice = (kind: string) => (scene: Scene) =>
  scene.page.evaluate((k) => void (window.devices.hold = k), kind);
const deviceAsked = (scene: Scene) =>
  until('a request for a device', () => scene.page.evaluate(() => window.devices.waiting > 0));
const letDevicesGo = (scene: Scene) => scene.page.evaluate(() => window.devices.release());

/** Published, as far as the page can tell only once the server has answered. */
const publishing = (kind: string, after = 500): Omit<Step, 'name'> => ({
  prepare: holdDevice(kind),
  reached: async (scene) => {
    await deviceAsked(scene);
    scene.stage.media.mute();
    await letDevicesGo(scene);
    await pause(after);
  },
  release: ({ stage }) => stage.media.release(),
});

/** A blurred picture is made by the page: what it shows is no camera track. */
const isBlurred = (page: Page, testId: string) =>
  page.getByTestId(testId).first().evaluate((el) => {
    const video = (el.matches('video') ? el : el.querySelector('video')) as HTMLVideoElement | null;
    const [shown] = (video?.srcObject as MediaStream | null)?.getVideoTracks() ?? [];
    return !!shown && !window.devices.given.includes(shown);
  });

const STEPS: Step[] = [
  {
    name: 'the ticket is on its way',
    prepare: holdRequests(/\/room-token/),
    reached: () => until('a request for a ticket', () => held.length > 0),
    release: letRequestsGo,
  },
  {
    name: 'the media server has not answered',
    prepare: ({ stage }) => stage.media.hold(),
    reached: ({ stage }) => until('a call to the media server', () => stage.media.held > 0),
    release: ({ stage }) => stage.media.release(),
  },
  {
    name: 'the media connection is being made',
    prepare: ({ page }) =>
      page.evaluate(() => {
        type Set = (this: RTCPeerConnection, to: RTCSessionDescriptionInit) => Promise<void>;
        const set = RTCPeerConnection.prototype.setRemoteDescription as Set;
        const answers: (() => void)[] = [];
        Object.assign(window, { answers });
        RTCPeerConnection.prototype.setRemoteDescription = async function wait(
          this: RTCPeerConnection,
          to: RTCSessionDescriptionInit,
        ) {
          await new Promise<void>((go) => answers.push(go));
          return set.call(this, to);
        };
      }),
    reached: ({ page }) =>
      until('an answer from the media server', () =>
        page.evaluate(() => (window as unknown as { answers: unknown[] }).answers.length > 0),
      ),
    release: ({ page }) =>
      page.evaluate(() =>
        (window as unknown as { answers: (() => void)[] }).answers.forEach((go) => go()),
      ),
  },
  {
    name: 'the browser asks for the microphone',
    prepare: holdDevice('audio'),
    reached: deviceAsked,
    release: letDevicesGo,
  },
  { name: 'the microphone is being published', ...publishing('audio') },
  {
    name: 'the browser asks for the camera',
    prepare: holdDevice('video'),
    reached: deviceAsked,
    release: letDevicesGo,
  },
  { name: 'the camera is being published', ...publishing('video') },
  {
    name: 'the browser asks for the camera that will be blurred',
    blur: true,
    prepare: holdDevice('video'),
    reached: deviceAsked,
    release: letDevicesGo,
  },
  {
    name: 'the blur is loading',
    blur: true,
    prepare: async (scene) => {
      await until('a blurred preview', () => isBlurred(scene.page, 'preview-video'));
      await holdRequests(/\/mediapipe\//)(scene);
    },
    reached: () => until('a request for the blur', () => held.length > 0),
    release: letRequestsGo,
  },
  // By then the blur has loaded: the preview had it before.
  { name: 'the blurred camera is being published', blur: true, ...publishing('video', 3000) },
  {
    name: 'the ticket of the host is on its way',
    asHost: true,
    prepare: holdRequests(/\/room-token/),
    reached: () => until('a request for a ticket', () => held.length > 0),
    release: letRequestsGo,
  },
  { name: 'the camera of the host is being published', asHost: true, ...publishing('video') },
];

describe.skipIf(!ready)('leaving while connecting', () => {
  let stage: Stage;
  let host: Awaited<ReturnType<Stage['host']>>['host'];
  let jwt: string;

  beforeAll(async () => {
    stage = await Stage.open();
    ({ host, jwt } = await stage.host());
    await stage.warm('/');
  });

  afterAll(async () => {
    await stage?.close();
  });

  /** A guest, or the host, in the lobby of a new meeting, camera and microphone on. */
  async function lobby({ blur, asHost }: Pick<Step, 'blur' | 'asHost'> = {}) {
    const { id, room, guestLink } = await stage.meeting(host);
    const context = await stage.context();
    if (asHost) await stage.signIn(context, jwt);
    if (blur) await context.addInitScript(() => localStorage.setItem('redmeet.blur.v1', '1'));
    const page = await context.newPage();
    const reports: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/join-events')) {
        const { kind, failureType } = request.postDataJSON() as Record<string, string>;
        reports.push(failureType ?? kind!);
      }
    });
    await page.goto(asHost ? `${stage.url}/join/${id}?as=host` : guestLink);
    await page.getByTestId('name-input').fill('Somebody');
    return { page, room, reports };
  }

  const previewOn = (page: Page) =>
    until('the preview', async () => new Set(await devicesOn(page)).size === 2);

  /** Off this page the way a person goes: without the browser loading a new one. */
  async function leave(page: Page) {
    await page.evaluate(() => Object.assign(window, { samePage: true }));
    await page.locator('header a[href="/"]').click();
    await page.waitForURL(`${stage.url}/`);
    expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
  }

  /**
   * The devices go off with the click, the server hears of it a moment
   * later, and neither changes again when the rest arrives.
   */
  async function expectGone(page: Page, room: string) {
    const start = Date.now();
    const late: Record<string, number> = {};
    for (let ms = 0; ms < WATCH_MS; ms = Date.now() - start) {
      for (const kind of await devicesOn(page)) if (ms > 300) late[`${kind} on`] = ms;
      for (const [, tracks] of await stage.inRoom(room)) {
        if (ms > 1500) late[`in the meeting, ${tracks} published`] = ms;
      }
      await pause(50);
    }
    expect(late).toEqual({});
  }

  it('joins, when nobody leaves', async () => {
    const { page, room, reports } = await lobby();
    await previewOn(page);
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('both devices in the room', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    expect(reports).toEqual(['joined']);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('join-left').waitFor();
    await until('an empty room', async () => (await stage.inRoom(room)).size === 0);
    expect(await devicesOn(page)).toEqual([]);
    await page.context().close();
  });

  it('joins with the background blurred, when nobody leaves', async () => {
    const { page, room, reports } = await lobby({ blur: true });
    await previewOn(page);
    await until('a blurred preview', () => isBlurred(page, 'preview-video'));
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('both devices in the room', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    await until('a blurred picture in the room', () => isBlurred(page, 'room-grid'));
    expect(reports).toEqual(['joined']);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('join-left').waitFor();
    expect(await devicesOn(page)).toEqual([]);
    await page.context().close();
  });

  it.each(STEPS)('while $name', async (step) => {
    const { page, room, reports } = await lobby(step);
    const scene = { stage, page };
    try {
      await previewOn(page);
      await step.prepare(scene);
      await page.getByTestId('join-button').click();
      await step.reached(scene);
      await page.getByTestId('room-connecting').waitFor();
      await leave(page);
      await step.release(scene);
      await expectGone(page, room);
      expect(reports).toEqual([]);
    } finally {
      stage.media.release();
      await page.context().close();
    }
  });

  it('while the lobby still waits for the camera and microphone', async () => {
    const { page, room } = await lobby();
    const scene = { stage, page };
    await previewOn(page);
    await holdDevice('audio')(scene);
    await page.getByTestId('camera-toggle').click();
    await deviceAsked(scene);
    await holdRequests(/\/room-token/)(scene);
    await page.getByTestId('join-button').click();
    await until('a request for a ticket', () => held.length > 0);
    await letDevicesGo(scene);
    await pause(300);
    expect(await devicesOn(page)).toEqual([]);
    await leave(page);
    await letRequestsGo(scene);
    await expectGone(page, room);
    await page.context().close();
  });

  it('keeps no device on that the lobby has asked for again meanwhile', async () => {
    const { page } = await lobby();
    const scene = { stage, page };
    await previewOn(page);
    await holdDevice('audio')(scene);
    await page.getByTestId('camera-toggle').click();
    await deviceAsked(scene);
    await page.getByTestId('mic-toggle').click();
    await letDevicesGo(scene);
    await pause(300);
    expect(await devicesOn(page)).toEqual([]);
    await page.context().close();
  });

  it.each([
    { what: 'the camera', kind: 'video', button: 'room-camera-toggle', before: 'off' },
    { what: 'the camera it had before', kind: 'video', button: 'room-camera-toggle', before: 'on' },
    { what: 'the microphone', kind: 'audio', button: 'room-mic-toggle', before: 'off' },
    { what: 'a screen to share', kind: 'screen', button: 'room-share-toggle', before: 'none' },
  ])('from the room, while the browser asks for $what', async ({ kind, button, before }) => {
    const { page, room } = await lobby();
    const scene = { stage, page };
    await previewOn(page);
    if (before === 'off') {
      await page.getByTestId(kind === 'video' ? 'camera-toggle' : 'mic-toggle').click();
    }
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    if (before === 'on') {
      await page.getByTestId(button).click();
      await until('the camera off', async () => !(await devicesOn(page)).includes('video'));
    }
    await holdDevice(kind)(scene);
    await page.getByTestId(button).click();
    await deviceAsked(scene);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('join-left').waitFor();
    await letDevicesGo(scene);
    await expectGone(page, room);
    await page.context().close();
  });

  it.each(['audio', 'video'])('from the room, while the %s is taken up again after a lost connection', async (kind) => {
    const { page, room } = await lobby();
    const scene = { stage, page };
    await previewOn(page);
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('both devices in the room', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    const [identity] = [...(await stage.inRoom(room)).keys()];
    // The server has forgotten this person, so all of it is made anew.
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    await stage.liveKit.removeParticipant(room, identity!).catch(() => undefined);
    await holdDevice(kind)(scene);
    stage.media.release();
    await deviceAsked(scene);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('join-left').waitFor();
    await letDevicesGo(scene);
    await expectGone(page, room);
    await page.context().close();
  });

  it('back in the meeting, while the page still asks why it was put out before', async () => {
    const { page, room } = await lobby();
    const scene = { stage, page };
    const joinWithBoth = async () => {
      await previewOn(page);
      await page.getByTestId('join-button').click();
      await page.getByTestId('meeting-room').waitFor();
      await until('both devices in the room', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    };
    await joinWithBoth();
    const [identity] = [...(await stage.inRoom(room)).keys()];
    await holdRequests(/\/join-info/)(scene);
    await stage.liveKit.removeParticipant(room, identity!);
    await until('both devices off', async () => (await devicesOn(page)).length === 0);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('rejoin-button').click();
    await joinWithBoth();
    await letRequestsGo(scene);
    await pause(3000);
    // In the meeting with both devices on, the page has to show the meeting.
    expect((await stage.inRoom(room)).size).toBe(1);
    expect(await page.getByTestId('meeting-room').isVisible()).toBe(true);
    await page.getByTestId('leave-button').click();
    await expectGone(page, room);
    await page.context().close();
  });

  it('shares a screen, when nobody leaves', async () => {
    const { page, room } = await lobby();
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await page.getByTestId('room-share-toggle').click();
    await page.getByTestId('share-stage').waitFor();
    await until('three tracks', async () => [...(await stage.inRoom(room)).values()].join() === '3');
    await page.getByTestId('room-share-toggle').click();
    await until('two tracks', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    await page.context().close();
  });
});
