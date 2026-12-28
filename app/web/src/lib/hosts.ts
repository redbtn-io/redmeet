import 'server-only';
import type { HydratedDocument } from 'mongoose';

import { isValidSlug, normalizeAvailabilityWindows, slugify } from '@redmeet/core';

import { getDb } from '@/lib/db';
import { resolveMeetingSettings } from '@/lib/meeting-settings';
import type { SessionUser } from '@/lib/session';
import { MeetHost, type MeetHostDoc } from '@/models/meet-host';
import { MeetType, type MeetTypeDoc } from '@/models/meet-type';

/**
 * Host profile lifecycle. A profile is created lazily on first sign-in
 * so the dashboard never dead-ends on an empty state: slug from the
 * email local part (uniquified), one starter meeting type, the same
 * shape the 2025 app assumed existed.
 */

export async function ensureHost(user: SessionUser): Promise<HydratedDocument<MeetHostDoc>> {
  await getDb();
  const existing = await MeetHost.findOne({ ownerId: user.userId });
  if (existing) return existing;

  const base = slugify(user.email) || 'host';
  let slug = isValidSlug(base) ? base : `${base}-meet`;
  for (let n = 2; await MeetHost.exists({ slug }); n += 1) {
    slug = `${base}-${n}`;
  }
  const displayName = user.email
    .split('@')[0]!
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  const host = await MeetHost.create({
    ownerId: user.userId,
    ownerEmail: user.email,
    slug,
    displayName,
    bio: '',
    color: '#dc2626',
    timeZone: 'America/New_York',
    calendarIds: ['primary'],
    calendarSelection: [],
    calendarWriteTarget: null,
    googleConnectionId: null,
    googleConnectionIds: [],
  });
  await MeetType.create({
    hostId: host._id,
    slug: 'intro',
    name: 'Intro call',
    description: 'A first conversation.',
    lengthMinutes: 30,
    active: true,
    sort: 0,
  });
  return host;
}

export async function getHostBySlug(slug: string): Promise<MeetHostDoc | null> {
  await getDb();
  return MeetHost.findOne({ slug });
}

export async function listMeetingTypes(hostId: MeetHostDoc['_id'], activeOnly = false): Promise<MeetTypeDoc[]> {
  await getDb();
  return MeetType.find(activeOnly ? { hostId, active: true } : { hostId, deletedAt: null }).sort({ sort: 1, createdAt: 1 });
}

/* ---------------- serializers ---------------- */

export function hostPrivateJson(host: MeetHostDoc) {
  return {
    slug: host.slug,
    displayName: host.displayName,
    bio: host.bio,
    color: host.color,
    timeZone: host.timeZone,
    availabilityWindows: normalizeAvailabilityWindows(host.availabilityWindows),
    calendarIds: host.calendarIds,
    calendarSelection: (host.calendarSelection ?? []).map((e) => ({
      connectionId: e.connectionId,
      calendarId: e.calendarId,
      email: e.email ?? '',
      summary: e.summary ?? '',
    })),
    calendarWriteTarget: host.calendarWriteTarget
      ? {
          connectionId: host.calendarWriteTarget.connectionId,
          calendarId: host.calendarWriteTarget.calendarId,
        }
      : null,
    googleConnectionId: host.googleConnectionId ?? null,
    googleConnectionEmail: host.googleConnectionEmail ?? null,
    googleConnectionIds: host.googleConnectionIds ?? [],
    // The credential itself is NEVER serialised; only whether the host
    // has a connected calendar, so the UI can label it honestly.
    calendarConnected: typeof host.gatewayCredential === 'string' && host.gatewayCredential.length > 0,
    calendarConnectedAt: host.calendarConnectedAt ? host.calendarConnectedAt.toISOString() : null,
    bookingUrl: `https://meet.redbtn.io/${host.slug}`,
  };
}

export function meetingTypeJson(type: MeetTypeDoc) {
  // The behavior settings are served RESOLVED (Epic 5): a type
  // that never set them reports the defaults, so the settings
  // surface always shows the numbers a new booking will
  // actually get instead of a blank that means "trust me".
  const settings = resolveMeetingSettings(type);
  return {
    id: String(type._id),
    slug: type.slug,
    name: type.name,
    description: type.description,
    lengthMinutes: type.lengthMinutes,
    active: type.active,
    entryMode: type.entryMode ?? 'open',
    recordAutomatically: settings.recordAutomatically,
    participantLimit: settings.participantLimit,
    openLeadMinutes: settings.openLeadMinutes,
    closeLagMinutes: settings.closeLagMinutes,
    extensionMinutes: settings.extensionMinutes,
    extensionsAllowed: settings.extensionsAllowed,
  };
}

/** What a guest may see: the original's userDetails shape, renamed honestly. */
export function hostPublicJson(host: MeetHostDoc, types: MeetTypeDoc[]) {
  return {
    slug: host.slug,
    name: host.displayName,
    bio: host.bio,
    color: host.color,
    timeZone: host.timeZone,
    meetings: types.map((t) => ({
      id: String(t._id),
      link: t.slug,
      name: t.name,
      description: t.description,
      length: t.lengthMinutes,
      willRecord: t.recordAutomatically === true,
    })),
  };
}

/** The only meeting fields sent to the guest scheduler. */
export function flowMeeting(type: MeetTypeDoc) {
  return {
    link: type.slug,
    name: type.name,
    description: type.description,
    length: type.lengthMinutes,
    willRecord: type.recordAutomatically === true,
  };
}
