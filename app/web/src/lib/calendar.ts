import 'server-only';

import type { BusyInterval } from '@redmeet/core';

import { callGatewayTool, type GatewayAuth } from '@/lib/gateway';
import { logger } from '@/lib/log';

/**
 * Calendar access through redbtn's own connections: the MCP gateway's
 * `google/calendar` namespace, server-side only.
 *
 * Every function here takes an explicit GatewayAuth: the credential of
 * the host whose calendar is being touched, plus the connection id
 * that host chose. There is deliberately no ambient or app level
 * credential in this module. Resolving a host record to its auth is
 * lib/calendar-auth.ts's job.
 */

const NAMESPACE = 'google/calendar';

interface FreeBusyAnswer {
  calendars?: Record<
    string,
    { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }
  >;
}

/**
 * Busy intervals across the given calendars for a window, read under
 * the host's own credential and selected connection. Throws on gateway
 * failure; callers decide whether to degrade (the booking flow falls
 * back to the app's own confirmed bookings, never to "all free").
 */
export async function getBusyIntervals(
  auth: GatewayAuth,
  timeZone: string,
  calendarIds: string[],
  timeMinMs: number,
  timeMaxMs: number,
): Promise<BusyInterval[]> {
  const answer = await callGatewayTool<FreeBusyAnswer>(
    NAMESPACE,
    'gcal_freebusy_query',
    {
      timeMin: new Date(timeMinMs).toISOString(),
      timeMax: new Date(timeMaxMs).toISOString(),
      timeZone,
      items: calendarIds.map((id) => ({ id })),
    },
    auth,
  );
  const busy: BusyInterval[] = [];
  for (const [calendarId, entry] of Object.entries(answer.calendars ?? {})) {
    if (entry.errors?.length) {
      logger.warn('freebusy calendar errors', { calendarId, errors: JSON.stringify(entry.errors).slice(0, 200) });
    }
    for (const block of entry.busy ?? []) {
      const startMs = Date.parse(block.start);
      const endMs = Date.parse(block.end);
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) busy.push({ startMs, endMs });
    }
  }
  return busy;
}

export interface CalendarEventInput {
  summary: string;
  description: string;
  location: string;
  startMs: number;
  endMs: number;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  comments: string;
  /**
   * The guest's join link for the meeting room (Epic 2), stored
   * on the event's private extended properties so the app can
   * recover the link from the event itself. Empty when the
   * booking has no room stamped.
   */
  joinUrl: string;
}

/**
 * Write the confirmed booking onto the host's first calendar, under
 * the host's own credential and selected connection. Returns the
 * Google event id. The guest is an attendee, so Google sends the
 * invite (sendUpdates: 'all'), exactly as the 2025 flow did through
 * the old API.
 */
export async function createCalendarEvent(
  auth: GatewayAuth,
  timeZone: string,
  calendarId: string,
  input: CalendarEventInput,
): Promise<{ eventId: string; calendarId: string }> {
  const event = await callGatewayTool<{ id?: string }>(
    NAMESPACE,
    'gcal_events_insert',
    {
      calendarId,
      summary: input.summary,
      description: input.description,
      location: input.location,
      start: { dateTime: new Date(input.startMs).toISOString(), timeZone },
      end: { dateTime: new Date(input.endMs).toISOString(), timeZone },
      attendees: input.guestEmail
        ? [{ email: input.guestEmail, displayName: input.guestName }]
        : [],
      sendUpdates: 'all',
      extendedProperties: {
        private: {
          name: input.guestName,
          email: input.guestEmail,
          phone: input.guestPhone,
          comments: input.comments,
          bookedVia: 'redmeet',
          joinUrl: input.joinUrl,
        },
      },
    },
    auth,
  );
  if (!event?.id) throw new Error('calendar insert returned no event id');
  return { eventId: event.id, calendarId };
}

/**
 * Delete a booking's calendar event, under the host's own credential
 * and the connection that owns the calendar the event was written to.
 * sendUpdates 'all', so the guest is told the meeting is cancelled,
 * matching how the invite reached them. Throws on gateway failure;
 * the caller (host cancel) decides how to report a removal that did
 * not land.
 */
export async function deleteCalendarEvent(
  auth: GatewayAuth,
  calendarId: string,
  eventId: string,
): Promise<void> {
  await callGatewayTool(
    NAMESPACE,
    'gcal_events_delete',
    { calendarId, eventId, sendUpdates: 'all' },
    auth,
  );
}

/**
 * Create a new secondary calendar on the connection the auth names,
 * under the host's own credential. The gateway's calendars.insert
 * adds it to the owner's calendar list automatically, so it shows
 * up in gcal_calendarlist_list (and therefore in the settings
 * picker and the profile route's selection re-proof) straight
 * away. Returns the created calendar's id and summary.
 */
export async function createCalendar(
  auth: GatewayAuth,
  summary: string,
  timeZone: string,
): Promise<{ id: string; summary: string; timeZone: string | null }> {
  const created = await callGatewayTool<{ id?: string; summary?: string; timeZone?: string }>(
    NAMESPACE,
    'gcal_calendars_insert',
    { summary, timeZone },
    auth,
  );
  if (!created?.id) throw new Error('calendar create returned no calendar id');
  return { id: created.id, summary: created.summary ?? summary, timeZone: created.timeZone ?? null };
}

/**
 * Delete a calendar on the connection the auth names, under the
 * host's own credential. Used to undo a calendar created from
 * Settings; the route re-proves ownership of both the connection
 * and the calendar before calling this.
 */
export async function deleteCalendar(auth: GatewayAuth, calendarId: string): Promise<void> {
  await callGatewayTool(NAMESPACE, 'gcal_calendars_delete', { calendarId }, auth);
}

export interface GoogleAccountSummary {
  connectionId: string;
  email: string;
  isDefault: boolean;
  status: string;
}

/**
 * The google accounts linked to the owner of `token`, and ONLY that
 * owner: the gateway lists connections for the credential it is
 * called with. This is the one sanctioned source of connection ids
 * for a credential; the connect flow stores no id that did not come
 * from this list under the same token.
 */
export async function listGoogleAccounts(token: string): Promise<GoogleAccountSummary[]> {
  const answer = await callGatewayTool<{
    accounts?: Array<{
      connectionId?: string | null;
      email?: string | null;
      isDefault?: boolean;
      status?: string | null;
    }>;
  }>(NAMESPACE, 'google_accounts_list', {}, { token });
  return (answer.accounts ?? [])
    .filter((a): a is { connectionId: string; email: string; isDefault?: boolean; status?: string | null } =>
      typeof a.connectionId === 'string' && typeof a.email === 'string',
    )
    .map((a) => ({
      connectionId: a.connectionId,
      email: a.email,
      isDefault: a.isDefault === true,
      status: a.status ?? 'unknown',
    }));
}

export interface CalendarSummary {
  id: string;
  summary: string;
  primary: boolean;
  accessRole: string;
  timeZone: string | null;
}

export interface ConnectionCalendars {
  connectionId: string;
  email: string;
  isDefault: boolean;
  status: string;
  calendars: CalendarSummary[];
  /** Set when this one connection's list failed; the rest still load. */
  error?: string;
}

/**
 * Every calendar on EVERY google connection the owner of `token` has
 * linked, grouped by connection. This is the settings picker's data
 * path: accounts come from google_accounts_list under the token
 * (the only sanctioned source of connection ids for it), and each
 * connection's calendars are listed with that connection's per-call
 * header. One connection failing does not sink the others.
 */
export async function listCalendarsByConnection(token: string): Promise<ConnectionCalendars[]> {
  const accounts = await listGoogleAccounts(token);
  const groups: ConnectionCalendars[] = [];
  for (const account of accounts) {
    try {
      const calendars = await listCalendars({ token, connectionId: account.connectionId });
      groups.push({ ...account, calendars });
    } catch (error) {
      logger.warn('calendar list failed for one connection', {
        connectionEmail: account.email,
        error: String(error),
      });
      groups.push({ ...account, calendars: [], error: 'Calendar list unavailable for this account' });
    }
  }
  return groups;
}

/** The calendars visible under an auth (a host credential plus its
 *  selected connection), for the settings calendar picker. */
export async function listCalendars(auth: GatewayAuth): Promise<CalendarSummary[]> {
  const answer = await callGatewayTool<{
    items?: Array<{
      id?: string;
      summary?: string;
      primary?: boolean;
      accessRole?: string;
      timeZone?: string;
    }>;
  }>(NAMESPACE, 'gcal_calendarlist_list', { maxResults: 100 }, auth);
  return (answer.items ?? [])
    .filter((c): c is { id: string; summary?: string; primary?: boolean; accessRole?: string; timeZone?: string } =>
      typeof c.id === 'string',
    )
    .map((c) => ({
      id: c.id,
      summary: c.summary ?? c.id,
      primary: c.primary === true,
      accessRole: c.accessRole ?? '',
      timeZone: c.timeZone ?? null,
    }));
}
