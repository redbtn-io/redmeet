/**
 * A meeting that runs over: the planned end has passed, the room is open,
 * and the host may have extended it. Whoever drops out, or comes late, gets
 * in for as long as the room is open. After that the meeting goes on for whoever
 * is in it, and only the host can come back.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { Stage, until } from './stage';

const MINUTE = 60_000;

describe.skipIf(!ready)('after the planned end', () => {
  let stage: Stage;
  let host: Awaited<ReturnType<Stage['host']>>['host'];
  let jwt: string;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    stage = await Stage.open();
    ({ host, jwt } = await stage.host());
    const { guestLink } = await stage.booking(host, { ends: MINUTE, closes: MINUTE });
    await stage.warm('/app', new URL(guestLink).pathname);
  });

  afterEach(async () => {
    stage.media.release();
    await Promise.all(open.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await stage?.close();
  });

  async function visit(link: string, signedIn = false, clockAhead = 0): Promise<Page> {
    const context = await stage.context();
    open.push(context);
    await context.addInitScript((ms) => {
      const now = Date.now;
      Date.now = () => now() + ms;
    }, clockAhead);
    if (signedIn) await stage.signIn(context, jwt);
    const page = await context.newPage();
    await page.goto(link);
    return page;
  }

  const extend = async (id: string) =>
    expect((await stage.api(jwt, `bookings/${id}/extend-room`, {})).status).toBe(200);

  async function joins(page: Page, room: string, people = 1) {
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('somebody in the room', async () => (await stage.inRoom(room)).size === people);
  }

  /** The time the page was given when it was made is up. */
  const timeUp = async (page: Page, closesAt: number) =>
    page.waitForTimeout(Math.max(0, closesAt - Date.now()) + 2500);

  /** The host and the guest are in a meeting, and its time is up. */
  async function overtime() {
    const closesAt = Date.now() + 25_000;
    const meeting = await stage.booking(host, { ends: -MINUTE, closes: 25_000 });
    const me = await visit(`${stage.url}/join/${meeting.id}?as=host`, true);
    await joins(me, meeting.room);
    const guest = await visit(meeting.guestLink);
    await joins(guest, meeting.room, 2);
    await timeUp(me, closesAt);
    return { ...meeting, me, guest };
  }

  /** The server puts somebody out, who then takes it for a lost connection. */
  const drop = (room: string, identity: string) => stage.liveKit.removeParticipant(room, identity);
  const hasEnded = (page: Page) => page.getByText('has ended').count();

  it('the dashboard lets the host in while the room is open, and not after', async () => {
    const over = await stage.booking(host, { ends: -5 * MINUTE, closes: 10 * MINUTE });
    const closed = await stage.booking(host, { ends: -20 * MINUTE, closes: -5 * MINUTE });
    const page = await visit(`${stage.url}/app`, true);
    await page.getByText(over.guestName).waitFor();
    await page.getByText(closed.guestName).waitFor();
    expect(await page.locator(`a[href="/join/${over.id}?as=host"]`).count()).toBe(1);
    expect(await page.locator(`a[href="/join/${closed.id}?as=host"]`).count()).toBe(0);
    // Nothing is left to cancel once it has taken place.
    const card = page.locator('div.flex-col.rounded-lg', { hasText: over.guestName });
    expect(await card.getByRole('link', { name: 'Join meeting' }).count()).toBe(1);
    expect(await card.getByRole('button', { name: 'Cancel booking' }).count()).toBe(0);
    await page.goto(`${stage.url}/join/${over.id}?as=host`);
    await joins(page, over.room);
  });

  it('back in after leaving, when the host has extended the room meanwhile', async () => {
    const closesAt = Date.now() + 15_000;
    const { id, room, guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 15_000 });
    const page = await visit(guestLink);
    await extend(id);
    await joins(page, room);
    await timeUp(page, closesAt);
    await page.getByTestId('leave-button').click();
    await page.getByTestId('rejoin-button').click();
    await page.getByTestId('join-lobby').waitFor();
    await joins(page, room);
  });

  it('in from the lobby, when the host has extended the room since the page was opened', async () => {
    const closesAt = Date.now() + 12_000;
    const { id, room, guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 12_000 });
    const page = await visit(guestLink);
    await page.getByTestId('join-button').waitFor();
    await extend(id);
    await timeUp(page, closesAt);
    await joins(page, room);
  });

  it('back in by way of the lobby, after the connection was lost for good', async () => {
    const closesAt = Date.now() + 15_000;
    const { id, room, guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 15_000 });
    const page = await visit(guestLink);
    stage.media.cut();
    await page.getByTestId('join-button').click();
    await page.getByTestId('join-failed').waitFor({ timeout: 60_000 });
    await extend(id);
    await timeUp(page, closesAt);
    stage.media.release();
    await page.getByRole('button', { name: 'Back to the lobby' }).click();
    await joins(page, room);
  });

  it('says so in the lobby when the room has closed', async () => {
    const { guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 8_000 });
    const page = await visit(guestLink);
    await page.getByTestId('join-button').waitFor();
    await page.getByRole('heading', { name: 'This meeting has ended' }).waitFor({ timeout: 20_000 });
    expect(await page.getByTestId('join-button').count()).toBe(0);
  });

  it('says so in the lobby too when the clock of the computer is ahead', async () => {
    const closesAt = Date.now() + 10_000;
    const { guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 10_000 });
    const page = await visit(guestLink, false, 6000);
    await page.getByTestId('join-button').waitFor();
    await page.waitForTimeout(Math.max(0, closesAt - Date.now() - 1500));
    expect(await page.getByTestId('join-button').isEnabled()).toBe(true);
    await page.getByRole('heading', { name: 'This meeting has ended' }).waitFor({ timeout: 10_000 });
  });

  it.each([
    {
      what: 'a lost connection',
      goesOut: async (page: Page, room: string) => {
        await drop(room, `host-${host._id}`);
        await page.getByRole('button', { name: 'Back to the lobby' }).click();
      },
    },
    {
      what: 'leaving',
      goesOut: async (page: Page) => {
        await page.getByTestId('leave-button').click();
        await page.waitForTimeout(4000);
        await page.getByTestId('rejoin-button').click();
      },
    },
  ])('the host comes back after $what, and ends it, while somebody is still in it', async ({ goesOut }) => {
    const { me, guest, room } = await overtime();
    await goesOut(me, room);
    await me.waitForTimeout(4000);
    expect(await hasEnded(me)).toBe(0);
    await joins(me, room, 2);
    await me.getByTestId('more-toggle').click();
    await me.getByTestId('end-meeting-button').click();
    await me.getByTestId('end-meeting-confirm').click();
    await me.getByTestId('join-gone').waitFor();
    await guest.getByTestId('join-gone').waitFor();
    await me.reload();
    await me.getByRole('heading', { name: 'This meeting has ended' }).waitFor();
  });

  it('a guest who drops out is told that there is no way back, not that it has ended', async () => {
    const { me, guest, id, room } = await overtime();
    await drop(room, `guest-${id}`);
    await guest.getByTestId('join-failed').or(guest.getByTestId('join-gone')).waitFor();
    expect(await guest.getByText('The host ended this meeting').count()).toBe(0);
    await guest.getByTestId('retry-button').click();
    await guest.getByText('nobody can join it any more').waitFor();
    expect(await hasEnded(guest)).toBe(0);
    await guest.reload();
    await guest.getByText('nobody can join it any more').waitFor();
    expect(await hasEnded(guest)).toBe(0);
    expect(await me.getByTestId('meeting-room').isVisible()).toBe(true);
  });

  it('a guest who still waits to be let in is told the same', async () => {
    const { MeetBooking } = await import('@/models/meet-booking');
    const { id, room, guestLink } = await stage.booking(host, { ends: -MINUTE, closes: 20_000 });
    await MeetBooking.updateOne({ _id: id }, { entryMode: 'waiting_room' });
    const me = await visit(`${stage.url}/join/${id}?as=host`, true);
    await joins(me, room);
    const guest = await visit(guestLink);
    await guest.getByTestId('ask-to-join-button').click();
    await guest.getByTestId('waiting-panel').waitFor();
    await guest.getByTestId('waiting-panel').waitFor({ state: 'detached' });
    await guest.getByText('nobody can join it any more').waitFor();
    expect(await hasEnded(guest)).toBe(0);
  });

  it('goes on until nobody is left, on the dashboard too', async () => {
    const { me, guest, id } = await overtime();
    const agenda = await visit(`${stage.url}/app`, true);
    const back = agenda.locator(`a[href="/join/${id}?as=host"]`);
    await back.waitFor();
    await me.getByTestId('leave-button').click();
    await me.waitForTimeout(4000);
    expect(await hasEnded(me)).toBe(0);
    await guest.getByTestId('leave-button').click();
    await me.getByRole('heading', { name: 'This meeting has ended' }).waitFor({ timeout: 20_000 });
    await agenda.reload();
    await agenda.getByText('Agenda').waitFor();
    await agenda.waitForTimeout(1000);
    expect(await back.count()).toBe(0);
  });
});
