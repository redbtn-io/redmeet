'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { endMeeting } from '@/lib/end-meeting';
import { Card, IconCopy, IconExternal, PageHeader } from './ui';

interface Host {
  slug: string;
  displayName: string;
  bio: string;
  color: string;
  timeZone: string;
  bookingUrl: string;
  calendarConnected: boolean;
  googleConnectionEmail: string | null;
}

interface MeetingType {
  id: string;
  slug: string;
  name: string;
  description: string;
  lengthMinutes: number;
  active: boolean;
}

interface Booking {
  id: string;
  kind?: string;
  guestName: string;
  guestEmail: string;
  start: string;
  end: string;
  status: string;
  meetingName: string;
  calendarError: string | null;
  roomStatus?: string;
  /** When the room closes: some time after the planned end, later if the host extended it. */
  roomExpiresAt?: string | null;
  /** That time is up, and somebody is still in it. */
  goesOn?: boolean;
  guestJoinUrl?: string | null;
  recording?: {
    status: string;
    durationSeconds: number | null;
    sizeBytes: number | null;
    error: string | null;
  } | null;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return '';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m} min ${s} sec` : `${s} sec`;
}

/** The agenda's bookings. A failed read throws: an empty agenda would say that nobody has booked. */
async function readBookings(): Promise<Booking[]> {
  const res = await fetch('/api/v0/bookings');
  if (!res.ok) throw new Error('bookings');
  return (await res.json()).bookings ?? [];
}

/**
 * Dashboard, the port of the original's Schedule page: your booking
 * link up top, your agenda below, booking cards in your colour. The
 * agenda lists this app's bookings (the original listed raw calendar
 * events; the bookings are the record of truth here, and each one is
 * also on the calendar).
 */
export default function Dashboard() {
  const [host, setHost] = useState<Host | null>(null);
  const [types, setTypes] = useState<MeetingType[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [copied, setCopied] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Instant meetings (Epic 8): the start form and the meeting
  // it just made.
  const [instantTitle, setInstantTitle] = useState('');
  const [instantEntryMode, setInstantEntryMode] = useState<'open' | 'waiting_room'>('open');
  const [instantRecord, setInstantRecord] = useState(false);
  const [instantBusy, setInstantBusy] = useState(false);
  const [instantCreated, setInstantCreated] = useState<Booking | null>(null);
  const [instantCopied, setInstantCopied] = useState(false);

  async function loadBookings() {
    setBookings(await readBookings());
  }

  useEffect(() => {
    let live = true;
    Promise.all([
      fetch('/api/v0/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error('me')))),
      fetch('/api/v0/meeting-types').then((r) => (r.ok ? r.json() : { meetingTypes: [] })),
      readBookings(),
    ])
      .then(([me, t, b]) => {
        if (!live) return;
        setHost(me.host);
        setTypes(t.meetingTypes ?? []);
        setBookings(b);
      })
      .catch(() => live && setError('Could not load your dashboard. Try again in a moment.'));
    return () => {
      live = false;
    };
  }, []);

  async function actOnBooking(b: Booking, action: 'cancel' | 'retry-calendar') {
    if (
      action === 'cancel' &&
      !window.confirm(`Cancel ${b.meetingName} with ${b.guestName}? The guest is notified and the slot opens up.`)
    ) {
      return;
    }
    setBusyId(b.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/v0/bookings/${b.id}/${action}`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(data.error ?? 'That did not work. Try again.');
      } else if (action === 'cancel' && data.calendarRemoved === false) {
        setActionError(
          'Booking cancelled, but the calendar event could not be removed. Delete it from your calendar so the slot fully opens up.',
        );
      }
      await loadBookings();
    } catch {
      setActionError('Could not reach the server. Try again.');
    } finally {
      setBusyId(null);
    }
  }

  async function startInstantMeeting() {
    setInstantBusy(true);
    setActionError(null);
    try {
      const res = await fetch('/api/v0/instant-meetings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          title: instantTitle,
          entryMode: instantEntryMode,
          recordAutomatically: instantRecord,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.booking) {
        setActionError(data.error ?? 'Could not start the meeting. Try again.');
        return;
      }
      setInstantCreated(data.booking as Booking);
      setInstantTitle('');
      await loadBookings();
    } catch {
      setActionError('Could not reach the server. Try again.');
    } finally {
      setInstantBusy(false);
    }
  }

  async function endInstantMeeting(b: Booking) {
    if (!window.confirm(`End ${b.meetingName} now? The room closes for everyone in it.`)) {
      return;
    }
    setBusyId(b.id);
    setActionError(null);
    try {
      const why = await endMeeting(b.id);
      if (why) {
        setActionError(`${b.meetingName} has not ended, and whoever is in it can go on talking. ${why}`);
        return;
      }
      if (instantCreated?.id === b.id) setInstantCreated(null);
      await loadBookings();
    } catch {
      setActionError('Could not reach the server. Try again.');
    } finally {
      setBusyId(null);
    }
  }

  const grouped = useMemo(() => {
    const map = new Map<string, Booking[]>();
    for (const b of bookings) {
      const day = new Date(b.start).toLocaleDateString('en-US');
      map.set(day, [...(map.get(day) ?? []), b]);
    }
    return [...map.entries()];
  }, [bookings]);

  async function copyLink() {
    if (!host) return;
    try {
      await navigator.clipboard.writeText(host.bookingUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  if (error) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <Card>
          <p className="text-sm text-text-secondary">{error}</p>
        </Card>
      </>
    );
  }
  if (!host) {
    return (
      <>
        <PageHeader title="Dashboard" />
        <p className="text-sm text-text-secondary">Loading...</p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={`${host.displayName}'s Schedule`}
        sub="Share your link, and bookings land here and on your calendar."
      />

      {!host.calendarConnected && (
        <Card className="mb-6 border-accent/40">
          <p className="text-sm font-medium">Calendar not connected</p>
          <p className="mt-1 text-sm text-text-secondary">
            Guests booking through your link see times from your redMeet bookings only, not
            your real calendar, and new bookings arrive without a calendar invite.{' '}
            <Link href="/app/settings" className="text-text-primary underline underline-offset-4">
              Connect your calendar in Settings
            </Link>{' '}
            to fix that.
          </p>
        </Card>
      )}

      <Card className="mb-6">
        <p className="text-xs uppercase tracking-[0.2em] text-text-secondary">Your booking link</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span
            className="rounded-lg px-3 py-2 font-mono text-sm text-white"
            style={{ backgroundColor: host.color }}
          >
            meet.redbtn.io/{host.slug}
          </span>
          <button
            onClick={copyLink}
            className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm text-text-secondary transition hover:text-text-primary"
          >
            <IconCopy /> {copied ? 'Copied' : 'Copy link'}
          </button>
          <a
            href={`/${host.slug}`}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm text-text-secondary transition hover:text-text-primary"
          >
            <IconExternal /> View page
          </a>
          <Link href="/app/settings" className="ml-auto text-sm text-text-secondary underline-offset-4 hover:underline">
            Edit profile and meeting types
          </Link>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {types.filter((t) => t.active).map((t) => (
            <a
              key={t.id}
              href={`/${host.slug}/${t.slug}`}
              target="_blank"
              rel="noreferrer"
              className="rounded-full border border-border px-3 py-1 text-xs text-text-secondary transition hover:text-text-primary"
            >
              {t.name}, {t.lengthMinutes} min
            </a>
          ))}
        </div>
      </Card>

      <Card className="mb-6">
        <p className="text-xs uppercase tracking-[0.2em] text-text-secondary">Instant meeting</p>
        <p className="mt-2 text-sm text-text-secondary">
          Start a call right now, no booking and no calendar invite. You get one
          link to send to whoever you want in it; everyone who opens it gets
          their own seat.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            data-testid="instant-title-input"
            value={instantTitle}
            onChange={(e) => setInstantTitle(e.target.value)}
            maxLength={120}
            placeholder="Meeting name (optional)"
            className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text-primary"
          />
          <select
            data-testid="instant-entry-mode"
            value={instantEntryMode}
            onChange={(e) => setInstantEntryMode(e.target.value as 'open' | 'waiting_room')}
            className="rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text-primary"
            aria-label="Who can join"
          >
            <option value="open">Anyone with the link joins</option>
            <option value="waiting_room">Waiting room, you let people in</option>
          </select>
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            <input
              type="checkbox"
              data-testid="instant-record-toggle"
              checked={instantRecord}
              onChange={(e) => setInstantRecord(e.target.checked)}
            />
            Record automatically
          </label>
          <button
            data-testid="start-instant-button"
            onClick={() => void startInstantMeeting()}
            disabled={instantBusy}
            className="rounded-lg px-4 py-2 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: host.color }}
          >
            {instantBusy ? 'Starting...' : 'Start instant meeting'}
          </button>
        </div>
        {instantCreated && (
          <div
            className="mt-4 rounded-lg border border-border p-3"
            data-testid="instant-created"
          >
            <p className="text-sm font-medium">
              {instantCreated.meetingName} is live. Send this link to your guests:
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code
                className="min-w-0 max-w-full truncate rounded bg-text-primary/10 px-2 py-1 text-xs"
                data-testid="instant-invite-link"
              >
                {instantCreated.guestJoinUrl}
              </code>
              <button
                onClick={() => {
                  if (!instantCreated.guestJoinUrl) return;
                  navigator.clipboard
                    .writeText(instantCreated.guestJoinUrl)
                    .then(() => {
                      setInstantCopied(true);
                      setTimeout(() => setInstantCopied(false), 2000);
                    })
                    .catch(() => undefined);
                }}
                className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm text-text-secondary transition hover:text-text-primary"
              >
                <IconCopy /> {instantCopied ? 'Copied' : 'Copy link'}
              </button>
              <a
                href={`/join/${instantCreated.id}?as=host`}
                target="_blank"
                rel="noreferrer"
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90"
                style={{ backgroundColor: host.color }}
              >
                Join now
              </a>
            </div>
          </div>
        )}
      </Card>

      <h3 className="mb-3 text-lg font-semibold">Agenda</h3>
      {actionError && (
        <p className="mb-3 rounded-lg border border-accent/40 px-3 py-2 text-sm text-text-secondary">
          {actionError}
        </p>
      )}
      {bookings.length === 0 ? (
        <Card>
          <p className="text-sm text-text-secondary">
            No bookings yet. When a guest books through your link, it shows up here.
          </p>
        </Card>
      ) : (
        <div className="flex flex-col space-y-4">
          {grouped.map(([day, dayBookings]) => {
            const isToday = new Date(day).toDateString() === new Date().toDateString();
            const weekday = new Date(day)
              .toLocaleDateString('en-US', { weekday: 'short' })
              .toLowerCase();
            const mmd = new Date(day).toLocaleDateString([], { month: 'numeric', day: 'numeric' });
            return (
              <div className="flex space-x-3" key={day}>
                <div className="flex flex-1 flex-col items-center text-sm" style={{ fontVariant: 'small-caps' }}>
                  <span className={isToday ? 'text-accent' : 'text-text-secondary'}>
                    <span className={`text-lg ${isToday ? 'font-bold' : ''}`}>{weekday}</span>
                    <br />
                    {mmd}
                  </span>
                </div>
                <div className="flex-1 space-y-2 overflow-hidden" style={{ flexGrow: 7 }}>
                  {dayBookings.map((b) => {
                    const start = new Date(b.start);
                    const end = new Date(b.end);
                    // A meeting that runs over can be joined until its room
                    // closes, and by the host while somebody is still in it.
                    // An instant one is over when its room is closed, well
                    // before the end time it was made with.
                    const overtime =
                      end < new Date() &&
                      b.roomStatus !== 'closed' &&
                      (!!b.goesOn || (!!b.roomExpiresAt && new Date(b.roomExpiresAt) > new Date()));
                    const ended =
                      (end < new Date() && !overtime) ||
                      (b.kind === 'instant' && b.roomStatus === 'closed');
                    const ongoing = start < new Date() && !ended && !overtime;
                    return (
                      <div
                        key={b.id}
                        className={`flex flex-col rounded-lg p-3 text-white ${ongoing ? 'pulse' : ''} ${ended || b.status === 'cancelled' ? 'opacity-35' : ''}`}
                        style={{ backgroundColor: ended || b.status === 'cancelled' ? '#9ca3af' : host.color }}
                      >
                        <div className="truncate text-sm font-medium">
                          {b.kind === 'instant'
                            ? b.meetingName
                            : `${b.meetingName} with ${b.guestName}`}
                        </div>
                        <div className="text-sm opacity-90">
                          {start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} -{' '}
                          {end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                          {b.kind === 'instant' && (
                            <span className="ml-2 rounded bg-black/30 px-1.5 py-0.5 text-xs">
                              instant
                            </span>
                          )}
                          {b.status === 'calendar_failed' && (
                            <span className="ml-2 rounded bg-black/30 px-1.5 py-0.5 text-xs">
                              calendar invite pending
                            </span>
                          )}
                          {b.status === 'pending_calendar' && (
                            <span className="ml-2 rounded bg-black/30 px-1.5 py-0.5 text-xs">
                              not on a calendar yet
                            </span>
                          )}
                          {b.status === 'cancelled' && (
                            <span className="ml-2 rounded bg-black/30 px-1.5 py-0.5 text-xs">
                              cancelled
                            </span>
                          )}
                        </div>
                        {b.status === 'calendar_failed' && b.calendarError && (
                          <div className="mt-1 truncate text-xs opacity-80" title={b.calendarError}>
                            Invite failed: {b.calendarError}
                          </div>
                        )}
                        {b.recording && b.recording.status !== 'idle' && (
                          <div className="mt-2 rounded bg-black/25 p-2" data-testid="booking-recording">
                            {b.recording.status === 'ready' && (
                              <>
                                <div className="text-xs font-medium">
                                  Recording, {formatDuration(b.recording.durationSeconds)}
                                  {b.recording.sizeBytes !== null &&
                                    `, ${formatBytes(b.recording.sizeBytes)}`}
                                </div>
                                <video
                                  controls
                                  preload="metadata"
                                  src={`/api/v0/bookings/${b.id}/recording`}
                                  className="mt-2 w-full max-w-md rounded"
                                />
                                <a
                                  href={`/api/v0/bookings/${b.id}/recording?download=1`}
                                  className="mt-2 inline-block cursor-pointer rounded bg-white px-2 py-1 text-xs font-medium text-black transition hover:bg-white/85"
                                >
                                  Download recording
                                </a>
                              </>
                            )}
                            {b.recording.status === 'recording' && (
                              <div className="text-xs">Recording is in progress.</div>
                            )}
                            {b.recording.status === 'processing' && (
                              <div className="text-xs">
                                The recording is finishing. It will appear here shortly; reload
                                the page to check.
                              </div>
                            )}
                            {b.recording.status === 'failed' && (
                              <div className="text-xs">
                                Recording failed
                                {b.recording.error ? `: ${b.recording.error}` : ''}. The meeting
                                itself was not affected.
                              </div>
                            )}
                          </div>
                        )}
                        {b.status !== 'cancelled' && !ended && b.roomStatus !== 'closed' && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            <a
                              href={`/join/${b.id}?as=host`}
                              target="_blank"
                              rel="noreferrer"
                              className="cursor-pointer rounded bg-white px-2 py-1 text-xs font-medium text-black transition hover:bg-white/85"
                            >
                              Join meeting
                            </a>
                            {b.guestJoinUrl && !b.goesOn && (
                              <button
                                onClick={() => {
                                  navigator.clipboard
                                    .writeText(b.guestJoinUrl!)
                                    .then(() => {
                                      setCopiedId(b.id);
                                      setTimeout(
                                        () => setCopiedId((id) => (id === b.id ? null : id)),
                                        2000,
                                      );
                                    })
                                    .catch(() => undefined);
                                }}
                                className="cursor-pointer rounded bg-black/30 px-2 py-1 text-xs text-white transition hover:bg-black/40"
                              >
                                {copiedId === b.id
                                  ? 'Copied'
                                  : b.kind === 'instant'
                                    ? 'Copy invite link'
                                    : 'Copy guest link'}
                              </button>
                            )}
                            {b.kind === 'instant' ? (
                              <button
                                onClick={() => endInstantMeeting(b)}
                                disabled={busyId === b.id}
                                className="cursor-pointer rounded bg-black/30 px-2 py-1 text-xs text-white transition hover:bg-black/40 disabled:opacity-50"
                              >
                                {busyId === b.id ? 'Working...' : 'End meeting'}
                              </button>
                            ) : overtime ? null : (
                              <>
                                {(b.status === 'calendar_failed' ||
                                  b.status === 'pending_calendar') && (
                                  <button
                                    onClick={() => actOnBooking(b, 'retry-calendar')}
                                    disabled={busyId === b.id}
                                    className="cursor-pointer rounded bg-black/30 px-2 py-1 text-xs text-white transition hover:bg-black/40 disabled:opacity-50"
                                  >
                                    {busyId === b.id ? 'Working...' : 'Retry invite'}
                                  </button>
                                )}
                                <button
                                  onClick={() => actOnBooking(b, 'cancel')}
                                  disabled={busyId === b.id}
                                  className="cursor-pointer rounded bg-black/30 px-2 py-1 text-xs text-white transition hover:bg-black/40 disabled:opacity-50"
                                >
                                  Cancel booking
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <hr className="mt-4 border-border" />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Card className="mt-6">
        <div data-testid="host-runbook">
          <h3 className="font-semibold">When a guest cannot join</h3>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-text-secondary">
            <li>
              Send them the link again. Use Copy guest link on their booking above. Most join
              problems are an old or cut off link, and a fresh copy of the same link fixes them.
            </li>
            <li>
              Check the clock and the door. The room opens a few minutes before the start and
              closes a few minutes after the end, and outside that window nobody can join. If
              your meeting uses a waiting room, your guest also needs you to let them in from
              the People panel inside the meeting.
            </li>
            <li>
              Ask them to allow the camera and microphone when the browser asks, or to join
              with microphone only or listen only. If it still fails, a different browser or
              network usually settles it. Running over? Extend the room from inside the
              meeting so nobody gets cut off.
            </li>
          </ol>
        </div>
      </Card>
    </>
  );
}
