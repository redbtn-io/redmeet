import 'server-only';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { ensureBookingRoom, guestJoinUrlFor } from '@/lib/rooms';
import { MeetBooking } from '@/models/meet-booking';
import { MeetHost } from '@/models/meet-host';
import { MeetType } from '@/models/meet-type';

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

/**
 * One booking as its confirmation shows it, shared by the page
 * (/booked/<id>) and by GET /api/public/bookings/:id, so the two
 * can never tell a guest different things. Knowing the booking
 * id is the whole access rule. Null means there is nothing to
 * show: a malformed or unknown id, or a record without its host
 * or its meeting type (an instant meeting has none by design).
 *
 * The join link (Epic 2, story 2.3.4) is null on a cancelled
 * booking. Bookings made before rooms existed are stamped lazily
 * here, so this is where their link first appears; when the
 * stamp fails the link is null too, and the caller says so
 * instead of showing a link that was never saved.
 */
export async function loadConfirmation(id: string) {
  if (!OBJECT_ID_RE.test(id)) return null;
  await getDb();
  const booking = await MeetBooking.findById(id);
  if (!booking) return null;
  const host = await MeetHost.findById(booking.hostId);
  const type = await MeetType.findById(booking.meetTypeId);
  if (!host || !type) return null;

  let joinUrl: string | null = null;
  if (booking.status !== 'cancelled') {
    try {
      await ensureBookingRoom(booking, type);
      joinUrl = guestJoinUrlFor(booking);
    } catch (error) {
      logger.error('lazy room stamp failed on confirmation', {
        bookingId: String(booking._id),
        error: String(error),
      });
    }
  }
  return { booking, host, type, joinUrl };
}
