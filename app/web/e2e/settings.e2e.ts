/**
 * The settings page: several cards, each with a button of its own. What is
 * saved is what the host sees, and saving one thing does not undo another.
 */
import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ready } from './settings';
import { Stage } from './stage';

const WORK = 'work@example.com';
const HOME = 'home@example.com';

describe.skipIf(!ready)('settings', () => {
  let stage: Stage;
  const open: BrowserContext[] = [];

  beforeAll(async () => {
    stage = await Stage.open();
    await stage.warm('/app/settings', '/api/v0/me', '/api/v0/meeting-types', '/api/v0/calendar/calendars', '/api/v0/branding');
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((context) => context.close()));
  });

  afterAll(async () => {
    await stage?.close();
  });

  type Host = Awaited<ReturnType<Stage['host']>>['host'];

  async function settings(jwt: string): Promise<Page> {
    const context = await stage.context();
    open.push(context);
    await stage.signIn(context, jwt);
    const page = await context.newPage();
    await page.goto(`${stage.url}/app/settings`);
    await page.locator('#bio').waitFor();
    return page;
  }

  async function ticked(host: Host): Promise<string[]> {
    const { MeetHost } = await import('@/models/meet-host');
    const now = await MeetHost.findById(host._id);
    return now!.calendarSelection.map((e) => `${e.connectionId} ${e.calendarId}`).sort();
  }

  describe('an account whose calendars cannot be read', () => {
    async function withBrokenHome() {
      const { host, jwt } = await stage.host();
      await stage.connectCalendars(
        host,
        [
          { connectionId: 'c-work', email: WORK, calendars: ['Office', 'Team'] },
          { connectionId: 'c-home', email: HOME, calendars: ['Family', 'Sport'], broken: true },
        ],
        [[0, 'Office'], [1, 'Family'], [1, 'Sport']],
      );
      const page = await settings(jwt);
      await page.getByText('Calendar list unavailable for this account').waitFor();
      return { host, page };
    }
    const save = async (page: Page) => {
      await page.getByRole('button', { name: 'Save calendar' }).click();
      await page.getByText('Calendar settings saved.').waitFor();
    };

    it('keeps what was ticked there when another account is changed', async () => {
      const { host, page } = await withBrokenHome();
      await page.getByLabel('Team').check();
      await save(page);
      expect(await ticked(host)).toEqual(['c-home Family', 'c-home Sport', 'c-work Office', 'c-work Team']);
    });

    it('shows what was ticked there, and takes away what the host unticks', async () => {
      const { host, page } = await withBrokenHome();
      expect(await page.getByLabel('Family').isChecked()).toBe(true);
      await page.getByLabel('Sport').uncheck();
      await save(page);
      expect(await ticked(host)).toEqual(['c-home Family', 'c-work Office']);
    });
  });

  describe('typed in one card, while another is saved', () => {
    const typed = async (page: Page) => ({
      name: await page.locator('#displayName').inputValue(),
      bio: await page.locator('#bio').inputValue(),
      from: await page.locator('#weekdayStart').inputValue(),
    });

    it.each([
      {
        what: 'a meeting type is added',
        save: async (page: Page) => {
          await page.getByPlaceholder('Name, e.g. Deep dive').fill('Deep dive');
          await page.getByPlaceholder('Link, e.g. deep-dive').fill('deep-dive');
          await page.getByRole('button', { name: 'Add type' }).click();
          await page.getByText('/deep-dive').waitFor();
        },
      },
      {
        what: 'a meeting type is changed',
        save: async (page: Page) => {
          await page.getByLabel('Entry mode for Intro call').selectOption('waiting_room');
          await page.getByText(', waiting room').waitFor();
        },
      },
      {
        what: 'the calendar is saved',
        save: async (page: Page) => {
          await page.getByRole('button', { name: 'Save calendar' }).click();
          await page.getByText('Calendar settings saved.').waitFor();
        },
      },
    ])('stays when $what', async ({ save }) => {
      const { host, jwt } = await stage.host();
      await stage.connectCalendars(host, [{ connectionId: 'c-work', email: WORK, calendars: ['Office'] }], [[0, 'Office']]);
      const page = await settings(jwt);
      await page.getByLabel('Office').waitFor();
      await page.locator('#displayName').fill('New name');
      await page.locator('#bio').fill('Half a sentence');
      await page.locator('#weekdayStart').fill('08:30');
      await save(page);
      await page.waitForTimeout(500);
      expect(await typed(page)).toEqual({ name: 'New name', bio: 'Half a sentence', from: '08:30' });
    });

    it('stays in the hours when the page is saved, and in the page when the hours are', async () => {
      const { jwt } = await stage.host();
      const page = await settings(jwt);
      await page.locator('#bio').fill('Saved');
      await page.locator('#weekdayStart').fill('08:30');
      await page.getByRole('button', { name: 'Save page' }).click();
      await page.getByText('Booking page saved.').waitFor();
      expect(await typed(page)).toMatchObject({ bio: 'Saved', from: '08:30' });
      await page.locator('#bio').fill('Half a sentence');
      await page.getByRole('button', { name: 'Save hours' }).click();
      await page.getByText('Booking hours saved.').waitFor();
      expect(await typed(page)).toMatchObject({ bio: 'Half a sentence', from: '08:30' });
      await page.reload();
      await page.locator('#bio').waitFor();
      expect(await typed(page)).toMatchObject({ bio: 'Saved', from: '08:30' });
    });

    it('goes on being typed while its own card is being saved', async () => {
      const { jwt } = await stage.host();
      const page = await settings(jwt);
      await page.route(/\/profile$/, async (route) => {
        const answer = await route.fetch();
        await page.locator('#bio').fill('First, and more');
        await route.fulfill({ response: answer });
      });
      await page.locator('#bio').fill('First');
      await page.getByRole('button', { name: 'Save page' }).click();
      await page.getByText('Booking page saved.').waitFor();
      expect((await typed(page)).bio).toBe('First, and more');
    });

    it('stays in the branding when the link of the page is changed', async () => {
      const { host, jwt } = await stage.host();
      await stage.givePremium(host);
      const page = await settings(jwt);
      await page.getByLabel('Business name').fill('Half a name');
      await page.locator('#slug').fill(`renamed-${host.slug}`.slice(0, 30));
      await page.getByRole('button', { name: 'Save page' }).click();
      await page.getByText('Booking page saved.').waitFor();
      await page.waitForTimeout(1500);
      expect(await page.getByLabel('Business name').inputValue()).toBe('Half a name');
    });
  });
});
