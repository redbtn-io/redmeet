import { NextResponse } from 'next/server';

import { gate, notFound } from '@/lib/api-gate';
import { getDb } from '@/lib/db';
import { ensureHost } from '@/lib/hosts';
import { resolveMeetingSettings } from '@/lib/meeting-settings';
import { keepRemovedOut } from '@/lib/moderation';
import { recordingStateFor } from '@/lib/recording';
import { goesOn, roomClosesAt, roomExtensionsLeft, roomPhase } from '@/lib/rooms';
import { MeetBooking } from '@/models/meet-booking';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v0/bookings/:id/waiting, the host's view of the
 * waiting room (Epic 4, feature 4.3). The in-room participant
 * list polls this: in a waiting room meeting it carries the
 * guest's admission state, so a waiting guest appears with
 * Admit and Deny the moment they ask. Owner scoped like
 * every booking route; a read, so the gate tolerates the
 * degraded session state.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const gated = await gate(request);
  if (!gated.ok) return gated.response;
  const host = await ensureHost(gated.user);
  const { id } = await params;
  await getDb();
  const booking = await MeetBooking.findOne({ _id: id, hostId: host._id });
  if (!booking) return notFound('No such booking');
  // The host's room asks every few seconds, which makes this
  // the moment to look. The answer does not wait for it.
  void keepRemovedOut(booking);

  const state = booking.guestAdmissionState ?? 'none';
  return NextResponse.json({
    entryMode: booking.entryMode ?? 'open',
    phase: roomPhase(booking, new Date()),
    // The same as in the guest's join-info: over, whatever the
    // clock says.
    ended: booking.roomStatus === 'closed',
    // Its time is up, and somebody is still in it.
    goesOn: await goesOn(booking),
    // Epic 6: the recording state rides the poll the host's
    // room already makes, so the host's indicator and the
    // start announcement are server driven like the guest's.
    recording: recordingStateFor(booking),
    // What the host's Extend the room button says: when the
    // room closes now, how much one press adds, and how many
    // presses are left.
    closesAt: roomClosesAt(booking).toISOString(),
    extensionMinutes: resolveMeetingSettings(booking).extensionMinutes,
    extensionsLeft: roomExtensionsLeft(booking),
    admission:
      state === 'none'
        ? null
        : {
            state,
            name: booking.guestAdmissionName || booking.guestName,
            requestedAt: booking.guestAdmissionRequestedAt
              ? booking.guestAdmissionRequestedAt.toISOString()
              : null,
            decidedAt: booking.guestAdmissionDecidedAt
              ? booking.guestAdmissionDecidedAt.toISOString()
              : null,
          },
    // Instant meetings (Epic 8): admission is per guest, so
    // the host's panel reads the list. Empty for booked
    // meetings, which use the single admission above.
    admissions: (booking.guestAdmissions ?? []).map((a) => ({
      identity: a.identity,
      name: a.name,
      state: a.state,
      requestedAt: a.requestedAt ? a.requestedAt.toISOString() : null,
      decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
    })),
  });
}
