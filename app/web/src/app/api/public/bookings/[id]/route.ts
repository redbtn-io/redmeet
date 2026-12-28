import { NextResponse } from 'next/server';

import { notFound } from '@/lib/api-gate';
import { guestBrand } from '@/lib/branding';
import { loadConfirmation } from '@/lib/confirmation';
import { roomOpensAt } from '@/lib/rooms';

export const dynamic = 'force-dynamic';

/**
 * GET /api/public/bookings/:id, the booking confirmation as
 * data: the facts /booked/<id> shows, for a client that draws
 * the confirmation itself. The access rule is that page's,
 * knowing the booking id, and like the page the answer carries
 * the guest's own join link, so it is never cached.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const found = await loadConfirmation(id);
  if (!found) return notFound('No such booking');
  const { booking, host, type, joinUrl } = found;
  return NextResponse.json({
    booking: {
      id: String(booking._id),
      status: booking.status,
      meetingName: type.name,
      hostName: host.displayName,
      hostSlug: host.slug,
      color: host.color,
      brand: await guestBrand(host),
      guestName: booking.guestName,
      start: booking.start.toISOString(),
      end: booking.end.toISOString(),
      timeZone: host.timeZone,
      lengthMinutes: type.lengthMinutes,
      willRecord: booking.recordAutomatically === true,
      joinUrl,
      opensAt: roomOpensAt(booking).toISOString(),
    },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
