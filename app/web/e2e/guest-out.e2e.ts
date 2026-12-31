/**
 * Somebody whose connection is gone hears nothing of what happens in the
 * meeting. Removed meanwhile, or the meeting ended meanwhile, their page
 * comes back to a meeting they are no longer part of.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { devicesOn, pause, Stage, until } from './stage';

const REMOVE = (identity: string) => ({ action: 'remove', identity });
const END = () => ({ action: 'end' });

describe.skipIf(!ready)('out of the meeting while the connection was gone', () => {
  let stage: Stage;
  let host: Awaited<ReturnType<Stage['host']>>['host'];
  let jwt: string;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    stage = await Stage.open();
    ({ host, jwt } = await stage.host());
  });

  afterEach(async () => {
    stage.media.release();
    await Promise.all(open.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await stage?.close();
  });

  async function enter(link: string, name: string, room: string, asHost = false) {
    const context = await stage.context();
    open.push(context);
    if (asHost) await stage.signIn(context, jwt);
    const page = await context.newPage();
    await page.goto(link);
    await page.getByTestId('name-input').fill(name);
    const before = new Set((await stage.inRoom(room)).keys());
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    let identity = '';
    await until(`${name} in the room`, async () => {
      const [who] = [...(await stage.inRoom(room))].filter(([i, tracks]) => !before.has(i) && tracks === 2);
      return (identity = who?.[0] ?? '');
    });
    return { context, page, identity };
  }

  const guest = async () => {
    const meeting = await stage.meeting(host);
    return { ...meeting, ...(await enter(meeting.guestLink, 'Guest', meeting.room)) };
  };

  const moderate = async (id: string, body: object) =>
    expect((await stage.api(jwt, `bookings/${id}/moderate`, body)).status).toBe(200);

  /** For how long somebody was back in the room, while LiveKit goes on trying. */
  async function watch(room: string, identity: string): Promise<number> {
    const start = Date.now();
    let since = 0;
    let longest = 0;
    while (Date.now() - start < 12_000) {
      const back = (await stage.inRoom(room)).has(identity);
      if (back) since ||= Date.now();
      else since = 0;
      if (back) longest = Math.max(longest, Date.now() - since, 1);
      await pause(50);
    }
    return longest;
  }

  async function expectOut(page: Page, words: string) {
    await page.getByTestId(words).waitFor({ timeout: 5000 });
    expect(await devicesOn(page)).toEqual([]);
  }

  it.each([
    { what: 'removed', body: REMOVE, words: 'join-removed' },
    { what: 'ended', body: END, words: 'join-gone' },
  ])('$what: never back in, when only the media connection was gone', async ({ body, words }) => {
    const { id, room, page, identity } = await guest();
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    await moderate(id, body(identity));
    await expectOut(page, words);
    stage.media.release();
    expect(await watch(room, identity)).toBe(0);
  });

  it.each([
    { what: 'removed', body: REMOVE, words: 'join-removed' },
    { what: 'ended', body: END, words: 'join-gone' },
  ])('$what: out at once, when all of the network was gone', async ({ body, words }) => {
    const { id, room, page, context, identity } = await guest();
    await context.setOffline(true);
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    await moderate(id, body(identity));
    await until('an empty room', async () => (await stage.inRoom(room)).size === 0);
    await context.setOffline(false);
    stage.media.release();
    const back = await watch(room, identity);
    console.log(`${body(identity).action}: back for ${back} ms`);
    expect(back).toBeLessThan(1500);
    await expectOut(page, words);
  });

  it('removed: put out by the server, when the page never hears of it', async () => {
    const { id, room, guestLink } = await stage.meeting(host);
    await enter(`${stage.url}/join/${id}?as=host`, 'Host', room, true);
    const { page, identity } = await enter(guestLink, 'Guest', room);
    await page.route(/\/join-info/, (route) => route.abort());
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    await moderate(id, REMOVE(identity));
    await until('the guest out', async () => !(await stage.inRoom(room)).has(identity));
    stage.media.release();
    const back = await watch(room, identity);
    console.log(`back for ${back} ms`);
    // The host's room asks every three seconds.
    expect(back).toBeLessThan(5000);
    expect((await stage.inRoom(room)).has(identity)).toBe(false);
  });

  it('ended from the dashboard: the host does not come back either', async () => {
    const { id, room } = await stage.meeting(host);
    const { page, identity } = await enter(`${stage.url}/join/${id}?as=host`, 'Host', room, true);
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    await moderate(id, END());
    await expectOut(page, 'join-gone');
    stage.media.release();
    expect(await watch(room, identity)).toBe(0);
  });
});
