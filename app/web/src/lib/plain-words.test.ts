/**
 * What a refused value says: the field by its label on the page, and
 * what is allowed in it. The schemas are the ones the routes use.
 */
import { meetingTypePatchSchema } from '@redmeet/core';
import { describe, expect, it } from 'vitest';

import { POST as book } from '@/app/api/public/[user]/[meeting]/book/route';

import { MEETING_TYPE_LABELS, plainWords } from './plain-words';

describe('refused values in plain words', () => {
  it.each([
    ['a number that is too small', { participantLimit: 1 }, 'People (max): enter 2 or more.'],
    ['a number that is too big', { participantLimit: 99 }, 'People (max): enter 50 or less.'],
    ['a fraction', { participantLimit: 2.5 }, 'People (max): enter a whole number.'],
    ['a number of twenty digits', { participantLimit: 1e19 }, 'People (max): enter a smaller number.'],
    ['a text that is too short', { name: '' }, 'Name: use at least 1 character.'],
    ['a text that is too long', { name: 'x'.repeat(121) }, 'Name: use at most 120 characters.'],
    ['a rule with its own message keeps it', { slug: 'Deep Dive' }, 'Lowercase words separated by dashes'],
    ['a field without a label keeps the old text', { lengthMinutes: 999 }, 'Too big: expected number to be <=480'],
  ])('%s', (_what, value: Record<string, unknown>, text) => {
    const parsed = meetingTypePatchSchema.safeParse(value, plainWords(MEETING_TYPE_LABELS));
    expect(parsed.error?.issues[0]?.message).toBe(text);
  });

  it('a route answers 400 with them', async () => {
    const body = { date: '2030-01-07', time: '10:00AM', name: 'Guest', email: 'guest@example.com' };
    const res = await book(
      new Request('http://test.local/x', {
        method: 'POST',
        body: JSON.stringify({ ...body, comments: 'x'.repeat(1001) }),
      }),
      { params: Promise.resolve({ user: 'host', meeting: 'intro' }) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Comments: use at most 1000 characters.' });
  });
});
