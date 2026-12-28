import { NextResponse } from 'next/server';

import { siteOrigin } from '@redmeet/core';
import { guestBrand } from '@/lib/branding';
import { notFound } from '@/lib/api-gate';
import { getHostBySlug, hostPublicJson, listMeetingTypes } from '@/lib/hosts';

export const dynamic = 'force-dynamic';

/**
 * GET /api/public/:user, a host's public booking profile: name, bio,
 * brand colour, guest branding (null without it), and the meeting types
 * a guest may book. No session: guests have no account, that is the
 * point.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ user: string }> },
): Promise<NextResponse> {
  const { user } = await params;
  const host = await getHostBySlug(user);
  if (!host) return notFound('No booking page at that link');
  const types = await listMeetingTypes(host._id, true);
  const profile = { ...hostPublicJson(host, types), brand: await guestBrand(host) };
  const requested = new URL(request.url).searchParams.get('site');
  if (!requested) return NextResponse.json(profile);
  const site = siteOrigin(requested);
  const allowed = site && await guestBrand(host, site);
  return NextResponse.json({
    ...profile,
    embedPath: allowed ? `/book/${host.slug}/embed?site=${encodeURIComponent(site)}` : null,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
