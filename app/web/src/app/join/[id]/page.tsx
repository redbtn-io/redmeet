import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { BookingShell } from '@/components/booking/BookingShell';
import { guestBrand } from '@/lib/branding';
import { appointmentMetadata } from '@/lib/guest-metadata';

import { JoinLobby } from '@/components/join/JoinLobby';
import { getDb } from '@/lib/db';
import { logJoinFailure } from '@/lib/join-events';
import {
  goesOn,
  guestIdentityFor,
  guestJoinUrlFor,
  roomClosesAt,
  roomOpensAt,
  roomPhase,
} from '@/lib/rooms';
import { resolveSession, secretEquals } from '@/lib/session';
import { MeetBooking } from '@/models/meet-booking';
import { MeetHost } from '@/models/meet-host';
import { MeetType } from '@/models/meet-type';

export const dynamic = 'force-dynamic';

/**
 * The meeting join page (Epic 2), /join/<booking id>.
 *
 * Two ways in, one page:
 *
 *   - The GUEST arrives with their join link, ?t=<guest join
 *     token>. The token is checked here, in constant time,
 *     against the booking, and a bad one gets a plain refusal.
 *     Nothing about the room is reachable without it.
 *   - The HOST arrives from their dashboard with ?as=host. Host
 *     mode is NOT granted by the parameter: it is granted when
 *     the signed-in session owns this booking's host record.
 *     Anyone else who types ?as=host just gets the guest path,
 *     which still wants the token. (The mint endpoint behind
 *     host mode is session gated and owner scoped besides.)
 *
 * The lobby itself (preview, devices, the connect, and the
 * minimal in room shell) is the JoinLobby client component.
 * Where the room is in its lifecycle is computed here for first
 * paint: a cancelled or closed meeting is a plain message, not
 * a lobby that fails at the Join button.
 */

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  return appointmentMetadata((await params).id, 'Join your meeting');
}

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

function Message({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-2xl border border-border bg-bg-secondary p-8">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-text-secondary">{body}</p>
    </div>
  );
}

export default async function JoinPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ t?: string; as?: string }>;
}) {
  const { id } = await params;
  const { t, as } = await searchParams;
  if (!OBJECT_ID_RE.test(id)) notFound();
  await getDb();
  const booking = await MeetBooking.findById(id);
  if (!booking) notFound();
  const host = await MeetHost.findById(booking.hostId);
  const type = booking.meetTypeId ? await MeetType.findById(booking.meetTypeId) : null;
  // A booked meeting without its type is a broken record. An
  // instant meeting (Epic 8) has no type by design; the name
  // the page shows is the title the host gave it.
  if (!host || (!type && booking.kind !== 'instant')) notFound();
  const brand = await guestBrand(host);
  const shellColor = host.color;
  function Shell({ children }: { children: React.ReactNode }) {
    return (
      <BookingShell brand={brand} color={shellColor}>
        <main className="mx-auto w-full max-w-4xl px-3 pt-4 sm:px-6 sm:pt-10">{children}</main>
      </BookingShell>
    );
  }
  const meetingName = type?.name ?? (booking.title || 'Instant meeting');

  // Host mode: the session, not the query string, decides.
  let hostMode = false;
  if (as === 'host') {
    try {
      const session = await resolveSession(
        new Request('https://meet.redbtn.io', { headers: await headers() }),
      );
      if (session.ok) {
        const ownHost = await MeetHost.findOne({ ownerId: session.user.userId });
        hostMode = Boolean(ownHost && String(ownHost._id) === String(booking.hostId));
      }
    } catch {
      hostMode = false;
    }
  }

  if (!hostMode) {
    if (!t || !booking.guestJoinToken || !secretEquals(booking.guestJoinToken, t)) {
      // Logged in the Epic 5 vocabulary: a guest who lands
      // here never reaches the token routes, so this is the
      // only record that their link was bad. The token value
      // itself is never logged, only the mismatch.
      logJoinFailure('bad_token', { bookingId: id, role: 'guest', detail: 'join_page' });
      return (
        <Shell>
          <Message
            title="That join link is not valid"
            body={
              booking.kind === 'instant'
                ? "This link does not match this meeting's invite. Use the exact link the host sent you. If you copied it by hand, check nothing was cut off."
                : "This link does not match this meeting's invite. Use the exact link from your calendar invite or your booking confirmation page. If you copied it by hand, check nothing was cut off."
            }
          />
        </Shell>
      );
    }
  }

  // A removed guest (Epic 4) is told so at the door: their
  // link is dead for this meeting no matter what the clock
  // says, and the mint would refuse them anyway. On an instant
  // meeting removal is per guest and the page cannot know the
  // caller's guest key (it lives in their browser), so the
  // lobby checks it through join-info instead.
  if (
    !hostMode &&
    booking.kind !== 'instant' &&
    (booking.removedIdentities ?? []).includes(guestIdentityFor(id))
  ) {
    return (
      <Shell>
        <Message
          title="You were removed from the meeting"
          body="The host removed you from this meeting, so this link no longer works. If that is a surprise, reply to your calendar invite and ask the host."
        />
      </Shell>
    );
  }

  const phase = roomPhase(booking, new Date());
  if (phase === 'cancelled') {
    return (
      <Shell>
        <Message
          title="This meeting was cancelled"
          body={`${meetingName} with ${host.displayName} was cancelled, so there is no room to join. If that is a surprise, ${
            booking.kind === 'instant' ? 'ask the host' : 'reply to your calendar invite and ask the host'
          }.`}
        />
      </Shell>
    );
  }
  const goingOn = phase === 'closed' && (await goesOn(booking));
  if (phase === 'closed' && !(goingOn && hostMode)) {
    return (
      <Shell>
        <Message
          title={goingOn ? 'The room for this meeting has closed' : 'This meeting has ended'}
          body={`${
            goingOn
              ? 'The time for this meeting is up, so nobody can join it any more.'
              : 'The room for this meeting has closed.'
          } If you still need to talk, book a new time from the host's page.`}
        />
      </Shell>
    );
  }

  const tz = host.timeZone;
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(booking.start);
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  const timeLabel = `${timeFmt.format(booking.start)} to ${timeFmt.format(booking.end)}`;

  return (
    <Shell>
      <JoinLobby
        bookingId={String(booking._id)}
        mode={hostMode ? 'host' : 'guest'}
        guestToken={hostMode ? null : (t ?? null)}
        meetingName={meetingName}
        hostName={host.displayName}
        initialName={hostMode ? host.displayName : booking.guestName}
        dateLabel={dateLabel}
        timeLabel={timeLabel}
        opensAt={roomOpensAt(booking).toISOString()}
        closesAt={roomClosesAt(booking).toISOString()}
        opensLabel={timeFmt.format(roomOpensAt(booking))}
        closesLabel={timeFmt.format(roomClosesAt(booking))}
        entryMode={booking.entryMode ?? 'open'}
        kind={booking.kind ?? 'booked'}
        willRecord={booking.recordAutomatically === true}
        inviteUrl={
          hostMode && booking.kind === 'instant' ? guestJoinUrlFor(booking) : null
        }
      />
    </Shell>
  );
}
