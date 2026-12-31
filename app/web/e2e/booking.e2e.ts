/** The booking page, as a guest uses it. */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { weekdayAhead } from '../test/weekday';
import { ready } from './settings';
import { Stage, until } from './stage';

describe.skipIf(!ready)('booking', () => {
  let stage: Stage;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    stage = await Stage.open();
    const { host } = await stage.host();
    await stage.warm(`/${host.slug}/intro`);
  });

  afterEach(async () => {
    stage.calendars.writing = Promise.resolve();
    await Promise.all(open.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await stage?.close();
  });

  type Host = Awaited<ReturnType<Stage['host']>>['host'];

  async function bookings(host: Host) {
    const { MeetBooking } = await import('@/models/meet-booking');
    return MeetBooking.find({ hostId: host._id }).lean();
  }

  async function pickAndType(page: Page) {
    await page.locator('#time-picker button', { hasText: /^\d+:\d\d/ }).first().click();
    await page.getByLabel('Name').fill('Gwen Guest');
    await page.getByLabel('Email').fill('gwen@example.com');
  }

  /** A guest who has picked the first time of a day, and typed their name and address. */
  async function guest(host: Host) {
    const context = await stage.context();
    open.push(context);
    const page = await context.newPage();
    await page.goto(`${stage.url}/${host.slug}/intro`);
    const date = weekdayAhead(4);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    if (date.slice(0, 7) !== today.slice(0, 7)) await page.getByLabel('Next month').click();
    await page
      .locator('button.available-date:not(.off-month-date)')
      .getByText(String(Number(date.slice(8))), { exact: true })
      .click();
    await pickAndType(page);
    return page;
  }
  const submit = (page: Page) => page.getByRole('button', { name: /^Schedule for/ }).click();
  const calendar = [{ connectionId: 'c-work', email: 'work@example.com', calendars: ['Office'] }];

  describe('an answer that gets lost', () => {
    it('sent again, the booking is there, and only once', async () => {
      const { host } = await stage.host();
      const page = await guest(host);
      let lost = 0;
      await page.route(/\/book$/, async (route) => {
        if (lost++) return route.continue();
        await route.fetch();
        await route.abort();
      });
      await submit(page);
      await page.getByText('Could not reach the server').waitFor();
      expect(await bookings(host)).toHaveLength(1);
      await submit(page);
      await page.getByText(/^Your booking is in for/).waitFor();
      const [booking, ...more] = await bookings(host);
      expect(more).toEqual([]);
      expect(await page.getByRole('link', { name: 'View your booking' }).getAttribute('href')).toBe(
        `/booked/${booking!._id}`,
      );
      await page.goto(`${stage.url}/booked/${booking!._id}`);
      await page.getByText('because the host calendar is not connected').waitFor();
    });

    it('sent again while the first is still being written to the calendar', async () => {
      const { host } = await stage.host();
      await stage.connectCalendars(host, calendar, [[0, 'Office']]);
      const page = await guest(host);
      let written = () => {};
      stage.calendars.writing = new Promise<void>((go) => (written = go));
      const before = stage.calendars.events.length;
      let lost = 0;
      await page.route(/\/book$/, async (route) => {
        if (lost++) return route.continue();
        void route.fetch().catch(() => undefined);
        await until('the booking', async () => (await bookings(host))[0]?.calendarAttempts !== undefined);
        await route.abort();
      });
      await submit(page);
      await page.getByText('Could not reach the server').waitFor();
      const again = page.waitForRequest(/\/book$/);
      await submit(page);
      await again;
      await page.waitForTimeout(1500);
      written();
      await page.getByText(/^(Scheduled for|Your booking is in|Your request is in|That time)/).waitFor();
      expect(await page.getByText(/^Scheduled for/).count()).toBe(1);
      expect((await bookings(host)).map((b) => b.status)).toEqual(['confirmed']);
      expect(stage.calendars.events.length - before).toBe(1);
    });

    it('sent again while the first takes very long: says no more than that the invite is not out yet', async () => {
      const { host } = await stage.host();
      await stage.connectCalendars(host, calendar, [[0, 'Office']]);
      const page = await guest(host);
      let written = () => {};
      stage.calendars.writing = new Promise<void>((go) => (written = go));
      let lost = 0;
      await page.route(/\/book$/, async (route) => {
        if (lost++) return route.continue();
        void route.fetch().catch(() => undefined);
        await until('the booking', async () => (await bookings(host)).length === 1);
        await route.abort();
      });
      await submit(page);
      await page.getByText('Could not reach the server').waitFor();
      await submit(page);
      await page.getByText(/^Your request is in for/).waitFor();
      expect(await page.getByText('The calendar invite has not gone out yet').count()).toBe(1);
      await page.getByRole('link', { name: 'View your booking' }).click();
      await page.getByText('The calendar invite has not gone out yet').waitFor();
      expect(await page.getByText('not connected').count()).toBe(0);
      written();
      await until('the invite', async () => (await bookings(host))[0]?.status === 'confirmed');
    });

    it('sent again after somebody else took the time, says so', async () => {
      const { host } = await stage.host();
      const [slow, quick] = [await guest(host), await guest(host)];
      let lost = 0;
      await slow.route(/\/book$/, (route) => (lost++ ? route.continue() : route.abort()));
      await submit(slow);
      await slow.getByText('Could not reach the server').waitFor();
      await quick.getByLabel('Name').fill('Quinn Quick');
      await submit(quick);
      await quick.getByText(/^Your booking is in for/).waitFor();
      await submit(slow);
      await slow.getByText('That time was just taken').waitFor();
      expect((await bookings(host)).map((b) => b.guestName)).toEqual(['Quinn Quick']);
    });
  });

  it('booked, and then the same once more: that is another booking, and the time is taken', async () => {
    const { host } = await stage.host();
    const page = await guest(host);
    // The times are read again after a booking. Until they are here the old ones can be picked.
    await page.route(/\/availability/, () => undefined);
    await submit(page);
    await page.getByText(/^Your booking is in for/).waitFor();
    await page.getByRole('button', { name: 'Close' }).click();
    await pickAndType(page);
    await submit(page);
    await page.getByText(/^(Your booking is in for|That time was just taken)/).waitFor();
    expect(await page.getByText('That time was just taken').count()).toBe(1);
    expect(await bookings(host)).toHaveLength(1);
  });

  it.each([
    ['+1 (212) 555-0123', '(212) 555-0123'],
    ['+12125550123', '(212) 555-0123'],
    ['+44 20 7946 0958', '+44 20 7946 0958'],
  ])('a phone number the browser fills in as %s reaches the host as %s', async (filled, wanted) => {
    const { host } = await stage.host();
    const page = await guest(host);
    await page.getByLabel('Phone Number').fill(filled);
    expect(await page.getByLabel('Phone Number').inputValue()).toBe(wanted);
    await submit(page);
    await page.getByText(/^Your booking is in for/).waitFor();
    expect((await bookings(host)).map((b) => b.guestPhone)).toEqual([wanted]);
  });
});
