/**
 * A meeting that runs over: the planned end has passed, the room is open,
 * and the host may have extended it. Whoever drops out, or comes late, gets
 * in for as long as the room is open.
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

  async function visit(link: string, signedIn = false): Promise<Page> {
    const context = await stage.context();
    open.push(context);
    if (signedIn) await stage.signIn(context, jwt);
    const page = await context.newPage();
    await page.goto(link);
    return page;
  }

  const extend = async (id: string) =>
    expect((await stage.api(jwt, `bookings/${id}/extend-room`, {})).status).toBe(200);

  async function joins(page: Page, room: string) {
    await page.getByTestId('join-button').click();
    await page.getByTestId('meeting-room').waitFor();
    await until('somebody in the room', async () => (await stage.inRoom(room)).size === 1);
  }

  /** The time the page was given when it was made is up. */
  const timeUp = async (page: Page, closesAt: number) =>
    page.waitForTimeout(Math.max(0, closesAt - Date.now()) + 2500);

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
    await joins(page, room);
    await extend(id);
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
});
