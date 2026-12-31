/**
 * Somebody whose connection is gone hears nothing of what happens in the
 * meeting. Removed meanwhile, or the meeting ended meanwhile, their page
 * comes back to a meeting they are no longer part of.
 */
import type { Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { devicesOn, pause, Stage, until } from './stage';

describe.skipIf(!ready)('out of the meeting while the connection was gone', () => {
  let stage: Stage;
  let host: Awaited<ReturnType<Stage['host']>>['host'];
  let jwt: string;

  beforeAll(async () => {
    stage = await Stage.open();
    ({ host, jwt } = await stage.host());
  });

  afterEach(() => stage.media.release());

  afterAll(async () => {
    await stage?.close();
  });

  async function guestInRoom() {
    const { id, room, guestLink } = await stage.meeting(host);
    const page = await (await stage.context()).newPage();
    await page.goto(guestLink);
    await page.getByTestId('name-input').fill('Guest');
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('the guest in the room', async () => [...(await stage.inRoom(room)).values()].join() === '2');
    const [identity] = [...(await stage.inRoom(room)).keys()];
    return { id, room, page, identity: identity! };
  }

  /** Out, and not back in for as long as LiveKit goes on trying. */
  async function expectOut(page: Page, room: string, words: string) {
    const start = Date.now();
    const back: number[] = [];
    while (Date.now() - start < 12_000) {
      if ((await stage.inRoom(room)).size) back.push(Date.now() - start);
      await pause(100);
    }
    console.log('in the room after release, ms:', back[0], back.at(-1), await page.locator('[data-testid^="join-"],[data-testid="meeting-room"]').first().getAttribute('data-testid'));
    await page.getByTestId(words).waitFor({ timeout: 5000 });
    expect(await devicesOn(page)).toEqual([]);
    expect(back).toEqual([]);
  }

  it.each([
    { what: 'removed', body: (identity: string) => ({ action: 'remove', identity }), words: 'join-removed' },
    { what: 'ended', body: () => ({ action: 'end' }), words: 'join-gone' },
  ])('$what meanwhile', async ({ body, words }) => {
    const { id, room, page, identity } = await guestInRoom();
    stage.media.cut();
    await page.getByTestId('reconnecting-banner').waitFor();
    expect((await stage.api(jwt, `bookings/${id}/moderate`, body(identity))).status).toBe(200);
    await until('an empty room', async () => (await stage.inRoom(room)).size === 0);
    stage.media.release();
    await expectOut(page, room, words);
    await page.context().close();
  });
});
