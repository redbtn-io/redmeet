/**
 * "End meeting" that does not get through. The meeting goes on, with
 * everybody else in it, and the host has to be told so and be able to end it.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { devicesOn, pause, Stage, until } from './stage';

const MINUTE = 60_000;

describe.skipIf(!ready)('ending a meeting without a connection', () => {
  let stage: Stage;
  let host: Awaited<ReturnType<Stage['host']>>['host'];
  let jwt: string;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    stage = await Stage.open();
    ({ host, jwt } = await stage.host());
    await stage.warm('/app');
  });

  afterEach(async () => {
    stage.media.release();
    await Promise.all(open.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await stage?.close();
  });

  async function visit(link: string, asHost: boolean): Promise<Page> {
    const context = await stage.context();
    open.push(context);
    if (asHost) await stage.signIn(context, jwt);
    const page = await context.newPage();
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto(link);
    return page;
  }

  async function join(link: string, name: string, room: string, people: number) {
    const page = await visit(link, name === 'Host');
    await page.getByTestId('name-input').fill(name);
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until(`${name} in the room`, async () => (await stage.inRoom(room)).size === people);
    return page;
  }

  async function hostAndGuest() {
    const { id, room, guestLink } = await stage.meeting(host);
    const me = await join(`${stage.url}/join/${id}?as=host`, 'Host', room, 1);
    const guest = await join(guestLink, 'Guest', room, 2);
    return { id, room, me, guest };
  }

  async function pressEnd(page: Page) {
    await page.getByTestId('more-toggle').click();
    await page.getByTestId('end-meeting-button').click();
    await page.getByTestId('end-meeting-confirm').click();
  }

  async function expectEnded(me: Page, guest: Page, room: string) {
    await me.getByTestId('join-gone').waitFor();
    await guest.getByTestId('join-gone').waitFor();
    await until('an empty room', async () => (await stage.inRoom(room)).size === 0);
    expect(await devicesOn(me)).toEqual([]);
  }

  it('in the room: says that the meeting goes on until it has ended', async () => {
    const { room, me, guest } = await hostAndGuest();
    await me.route(/\/moderate$/, (route) => route.abort());
    await pressEnd(me);
    const goesOn = me.getByRole('alertdialog', { name: 'The meeting has not ended' });
    await goesOn.waitFor();
    await pause(8000);
    expect(await goesOn.isVisible()).toBe(true);
    expect((await stage.inRoom(room)).size).toBe(2);
    await me.unroute(/\/moderate$/);
    await me.getByTestId('end-meeting-confirm').click();
    await expectEnded(me, guest, room);
  });

  it('in the room: says so too when the question was put away meanwhile', async () => {
    const { me } = await hostAndGuest();
    let answer = () => {};
    await me.route(/\/moderate$/, async (route) => {
      await new Promise<void>((go) => (answer = go));
      await route.fulfill({ status: 500, body: 'no' });
    });
    await pressEnd(me);
    await me.getByRole('button', { name: 'Cancel' }).click();
    answer();
    await me.getByRole('alertdialog', { name: 'The meeting has not ended' }).waitFor();
  });

  it('after the connection was lost for good: says so, and ends it from there', async () => {
    const { room, me, guest } = await hostAndGuest();
    await me.context().setOffline(true);
    stage.media.cut();
    await me.getByTestId('reconnecting-banner').waitFor();
    // The guest's connection comes back, the host's does not.
    stage.media.release();
    await pressEnd(me);
    await me.getByTestId('join-failed').waitFor({ timeout: 80_000 });
    await me.getByText('The meeting goes on for everyone else').waitFor();
    expect(await devicesOn(me)).toEqual([]);
    await me.getByTestId('failed-end-button').click();
    await me.getByText('The meeting has not ended').waitFor();
    expect(await guest.getByTestId('meeting-room').isVisible()).toBe(true);
    // Neither does it say otherwise once a way back in was tried.
    await me.getByTestId('retry-button').click();
    await me.getByText('Meeting infrastructure is unreachable').waitFor();
    await me.context().setOffline(false);
    await me.getByTestId('failed-end-button').click();
    await expectEnded(me, guest, room);
  });

  it('after the time is up: says so too, and ends it from there', async () => {
    const { MeetBooking } = await import('@/models/meet-booking');
    const { hostIdentityFor } = await import('@/lib/rooms');
    const { id, room, guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 10 * MINUTE });
    const me = await join(`${stage.url}/join/${id}?as=host`, 'Host', room, 1);
    const guest = await join(guestLink, 'Guest', room, 2);
    await MeetBooking.updateOne({ _id: id }, { roomExpiresAt: new Date(Date.now() - 1000) });
    await stage.liveKit.removeParticipant(room, hostIdentityFor(String(host._id)));
    await me.getByTestId('join-failed').waitFor();
    await me.getByText('The meeting goes on for everyone else').waitFor();
    // There is no way back in, which does not mean that it has ended.
    await me.getByTestId('retry-button').click();
    await me.getByText('Whoever is in the meeting can go on talking').waitFor();
    expect(await guest.getByTestId('meeting-room').isVisible()).toBe(true);
    await me.getByTestId('failed-end-button').click();
    await expectEnded(me, guest, room);
  });

  it('on the dashboard: the meeting stays where it can be joined and ended', async () => {
    const page = await visit(`${stage.url}/app`, true);
    await page.getByTestId('instant-title-input').fill('Dashboard call');
    await page.getByTestId('start-instant-button').click();
    await page.getByTestId('instant-created').waitFor();
    await page.route(/\/moderate$/, (route) => route.fulfill({ status: 502, body: 'no' }));
    const card = page.locator('div.flex-col.rounded-lg', { hasText: 'Dashboard call' });
    await card.getByRole('button', { name: 'End meeting' }).click();
    await page.getByText('Dashboard call has not ended').waitFor();
    expect(await page.getByTestId('instant-created').isVisible()).toBe(true);
    await page.unroute(/\/moderate$/);
    await card.getByRole('button', { name: 'End meeting' }).click();
    await page.getByTestId('instant-created').waitFor({ state: 'detached' });
    expect(await page.getByText('Dashboard call has not ended').count()).toBe(0);
  });
});
