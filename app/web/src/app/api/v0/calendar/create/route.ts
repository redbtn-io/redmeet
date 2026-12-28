import { NextResponse } from 'next/server';

import { calendarCreateSchema, calendarDeleteSchema } from '@redmeet/core';

import { badRequest, gate } from '@/lib/api-gate';
import { createCalendar, deleteCalendar, listCalendars, listGoogleAccounts } from '@/lib/calendar';
import { resolveHostCalendarToken } from '@/lib/calendar-auth';
import { ensureHost } from '@/lib/hosts';
import { logger } from '@/lib/log';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v0/calendar/create, make a new calendar on one of the
 * signed-in host's own google connections, from Settings.
 *
 * Ownership discipline matches the connect flow and the profile
 * route's selection re-proof: the connectionId in the request must
 * come back from google_accounts_list under the host's OWN stored
 * credential, and the create call itself runs under that credential
 * with that connection's per-call header. A host can only ever
 * create calendars on accounts that are theirs.
 *
 * The route stores nothing. The new calendar exists on the host's
 * google account the moment the gateway answers, and the settings
 * card ticks it and picks it as the write target locally; the
 * card's existing Save then persists that selection through the
 * profile route, which re-proves the new calendar against the
 * connection's live list like any other.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const gated = await gate(request, { mutate: true });
  if (!gated.ok) return gated.response;
  const host = await ensureHost(gated.user);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('Request body must be JSON');
  }
  const parsed = calendarCreateSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message ?? 'Check the form and try again');
  }
  const { connectionId, summary } = parsed.data;

  const token = await resolveHostCalendarToken(host);
  if (!token) {
    return badRequest('Connect your calendar first, then create a calendar on it.');
  }

  let accounts;
  try {
    accounts = await listGoogleAccounts(token);
  } catch (error) {
    logger.warn('calendar create accounts list failed', { error: String(error) });
    return NextResponse.json(
      { error: 'Could not verify your google accounts right now. Try again.' },
      { status: 502 },
    );
  }
  const chosen = accounts.find((a) => a.connectionId === connectionId);
  if (!chosen) {
    return NextResponse.json(
      { error: 'That google account is not linked under your redbtn credential.' },
      { status: 403 },
    );
  }

  let created;
  try {
    created = await createCalendar({ token, connectionId }, summary, host.timeZone);
  } catch (error) {
    logger.warn('calendar create failed', { error: String(error) });
    return NextResponse.json(
      { error: 'Google could not create that calendar. Try again.' },
      { status: 502 },
    );
  }

  return NextResponse.json({
    calendar: {
      connectionId,
      calendarId: created.id,
      email: chosen.email,
      summary: created.summary,
      primary: false,
      accessRole: 'owner',
      timeZone: created.timeZone,
    },
  });
}

/**
 * DELETE /api/v0/calendar/create, remove a calendar the host owns
 * on one of their own connections. The counterpart to POST, so a
 * calendar made from Settings can be undone without leaving the
 * app. Same re-proof: the connection must list under the host's
 * credential and the calendar must exist on that connection's live
 * list. The primary calendar is refused here (Google will not
 * delete it either, and the host's write target usually lives on
 * it). Nothing is removed from the host's stored selection here;
 * the settings card's Save re-proves the selection and drops what
 * no longer exists.
 */
export async function DELETE(request: Request): Promise<NextResponse> {
  const gated = await gate(request, { mutate: true });
  if (!gated.ok) return gated.response;
  const host = await ensureHost(gated.user);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest('Request body must be JSON');
  }
  const parsed = calendarDeleteSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest(parsed.error.issues[0]?.message ?? 'Check the request and try again');
  }
  const { connectionId, calendarId } = parsed.data;

  const token = await resolveHostCalendarToken(host);
  if (!token) {
    return badRequest('Connect your calendar first.');
  }

  let accounts;
  try {
    accounts = await listGoogleAccounts(token);
  } catch (error) {
    logger.warn('calendar delete accounts list failed', { error: String(error) });
    return NextResponse.json(
      { error: 'Could not verify your google accounts right now. Try again.' },
      { status: 502 },
    );
  }
  if (!accounts.some((a) => a.connectionId === connectionId)) {
    return NextResponse.json(
      { error: 'That google account is not linked under your redbtn credential.' },
      { status: 403 },
    );
  }

  let calendars;
  try {
    calendars = await listCalendars({ token, connectionId });
  } catch (error) {
    logger.warn('calendar delete list failed', { error: String(error) });
    return NextResponse.json(
      { error: 'Could not verify the calendars on that account. Try again.' },
      { status: 502 },
    );
  }
  const target = calendars.find((c) => c.id === calendarId);
  if (!target) {
    return badRequest('That calendar no longer exists on its account.');
  }
  if (target.primary) {
    return badRequest('Your primary calendar cannot be deleted.');
  }

  try {
    await deleteCalendar({ token, connectionId }, calendarId);
  } catch (error) {
    logger.warn('calendar delete failed', { error: String(error) });
    return NextResponse.json(
      { error: 'Google could not delete that calendar. Try again.' },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}
