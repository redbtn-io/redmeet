'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { isWholePhone, phoneText } from '@/lib/phone';

/**
 * The booking flow, ported from the original 2025 redMeet
 * (pages/calendar: Picker, DatePicker, TimePicker, Form, ResultMessage,
 * LoadingPage). Same shape and behaviour, three differences: state
 * instead of URL params, the app's public API instead of the retired
 * api.redbtn.io, and a result message that tells the truth about the
 * calendar write (the original only had success and error).
 */

export interface FlowMeeting {
  link: string;
  name: string;
  description: string;
  length: number;
  /** Auto record (Epic 9): the guest is told before they book. */
  willRecord?: boolean;
}

interface DayCell {
  date: string;
  day: number;
  inMonth: boolean;
  disabled: boolean;
}

function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * The guest's date. The page is first drawn on the server and then by React in
 * the browser, and both have to agree or React draws all of it again and loses
 * the light theme. So the first drawing goes by the server's date.
 */
function useToday(servedOn: string): Date {
  const [inBrowser, setInBrowser] = useState(false);
  useEffect(() => setInBrowser(true), []);
  const now = inBrowser ? new Date() : new Date(`${servedOn}T00:00`);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function buildMonth(year: number, month: number, today: Date): DayCell[] {
  const horizon = new Date(today.getFullYear(), today.getMonth() + 2, today.getDate());
  const first = new Date(year, month, 1);
  const startOffset = first.getDay(); // Sunday start, as the original header (S M T W T F S)
  const cells: DayCell[] = [];
  const cursor = new Date(year, month, 1 - startOffset);
  for (let i = 0; i < 42; i += 1) {
    const d = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + i);
    cells.push({
      date: toDateStr(d),
      day: d.getDate(),
      inMonth: d.getMonth() === month,
      disabled: d < today || d > horizon,
    });
    if (i >= 34 && cells[cells.length - 1]!.date === toDateStr(new Date(year, month + 1, 0))) break;
  }
  // Trim a fully out-of-month trailing week.
  while (cells.length > 35 && cells.slice(35).every((c) => !c.inMonth)) cells.splice(35);
  return cells;
}

/** A random name, also on a page without HTTPS, where randomUUID is missing. */
const randomName = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');

/**
 * What a guest types. The flow holds it, because the form is taken away
 * while a day's times load, and in an embed when the date is changed.
 */
function useGuestDetails() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [comments, setComments] = useState<string | false>(false);
  return { name, setName, email, setEmail, phoneNumber, setPhoneNumber, comments, setComments };
}
type GuestDetails = ReturnType<typeof useGuestDetails>;

export default function BookingFlow({
  slug,
  meeting,
  hostName,
  servedOn,
  embedded,
  onBack,
}: {
  slug: string;
  meeting: FlowMeeting;
  hostName: string;
  /** The server's date, YYYY-MM-DD. */
  servedOn: string;
  embedded?: boolean;
  onBack?: () => void;
}) {
  const today = useToday(servedOn);
  const [monthsAhead, setMonthsAhead] = useState(0);
  const shown = new Date(today.getFullYear(), today.getMonth() + monthsAhead);
  const year = shown.getFullYear();
  const month = shown.getMonth();
  const [date, setDate] = useState<string | null>(null);
  // null when they could not be loaded, which is not the same as none.
  const [times, setTimes] = useState<string[] | null>([]);
  const [time, setTime] = useState<string | null>(null);
  const [loadingTimes, setLoadingTimes] = useState(false);
  const [degraded, setDegraded] = useState(false);
  const [calendarConnected, setCalendarConnected] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [resultBookingId, setResultBookingId] = useState<string | null>(null);
  const [rereads, setRereads] = useState(0);
  const guest = useGuestDetails();

  const day = today.getTime();
  const cells = useMemo(() => buildMonth(year, month, new Date(day)), [year, month, day]);

  useEffect(() => {
    // Off without a day: "Change date" in an embed can take it away while its
    // times load, and nothing would unlock the calendar again.
    setLoadingTimes(!!date);
    setTime(null);
  }, [date, slug, meeting.link]);

  useEffect(() => {
    if (!date) return;
    let live = true;
    fetch(`/api/public/${slug}/${meeting.link}/availability?date=${date}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('availability'))))
      .then((data) => {
        if (!live) return;
        setTimes(data.times ?? []);
        setDegraded(!!data.degraded);
        setCalendarConnected(data.calendarConnected !== false);
      })
      .catch(() => {
        if (live) {
          setTimes(null);
          setDegraded(false);
        }
      })
      .finally(() => live && setLoadingTimes(false));
    return () => {
      live = false;
    };
  }, [date, slug, meeting.link, rereads]);

  // The chosen slot is gone, to this guest or to someone else.
  // The day is read again without the loading state, which would
  // take the form away with it.
  function rereadTimes() {
    setTime(null);
    setRereads((n) => n + 1);
  }

  // The guest asked for this one, so it does show that it loads.
  function retryTimes() {
    setLoadingTimes(true);
    rereadTimes();
  }

  // A phone-sized frame has its own scroll area. Keep the next step in
  // view, even when a guest chose a slot at the end of a long list.
  useEffect(() => {
    if (!embedded) return;
    window.scrollTo(0, 0);
    document.getElementById('time-picker')?.scrollTo(0, 0);
  }, [embedded, date, time]);

  function switchMonth(direction: number) {
    setMonthsAhead((n) => Math.max(0, n + direction));
  }

  const prettyDate = date
    ? new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      })
    : '';

  return (
    <div className="booking-flow mx-auto mt-6 flex w-full max-w-5xl flex-col space-y-4 rounded-2xl border border-border bg-bg-secondary md:mt-10">
      {(!embedded || onBack) && (
        <div className="border-b border-border">
          {onBack ? (
            <button onClick={onBack} className="cursor-pointer px-5 py-4 text-sm font-medium">← Back to meetings</button>
          ) : (
            <a href={`/${slug}`} className="block w-full px-5 py-4 text-sm font-medium hover:opacity-80"
              style={{ color: 'var(--link-color, var(--primary-color))' }}>← Back to meetings</a>
          )}
        </div>
      )}

      <div className="space-y-4 px-2 pt-3 pb-6 md:flex md:space-x-4 md:space-y-0 md:px-6">
        <div className="mx-auto mt-2 min-w-0 md:w-1/2">
          <div className="meeting-summary rounded-xl border border-border bg-bg p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-medium text-text-primary">{meeting.name}</h3>
              {!embedded && <p className="text-xs uppercase text-text-secondary">Eastern Time</p>}
            </div>
            <p className="mt-2 text-sm text-text-secondary">
              {meeting.description || `Meet with ${hostName}.`}
            </p>
            <p className="mt-1 text-sm text-text-secondary">{meeting.length} minutes</p>
            {meeting.willRecord && (
              <p className="mt-1 text-sm text-text-secondary">
                This meeting will be recorded. The recording starts automatically when the
                meeting begins.
              </p>
            )}
          </div>
          {embedded && date && (
            <button type="button" className="mt-2 min-h-10 px-2 text-sm font-medium underline underline-offset-4 md:hidden"
              onClick={() => { setTime(null); setDate(null); }}>
              ← Change date
            </button>
          )}
          <div className={embedded && date ? 'hidden md:block' : ''}>
            <br />
            <DatePicker
              title={`${shown.toLocaleString('en-US', { month: 'long' })} ${year !== today.getFullYear() ? year : ''}`}
              cells={cells}
              selected={date}
              onSelect={setDate}
              onMonth={switchMonth}
              loading={loadingTimes}
            />
          </div>
        </div>

        <div className={`flex pb-6 md:max-h-[648px] ${date ? 'w-full md:w-1/2 md:pl-6' : 'hidden md:block md:w-0'}`}>
          {date && (
            <TimePicker
              embedded={embedded}
              slug={slug}
              meeting={meeting}
              date={date}
              prettyDate={prettyDate}
              times={times}
              time={time}
              setTime={setTime}
              loadingTimes={loadingTimes}
              degraded={degraded}
              calendarConnected={calendarConnected}
              guest={guest}
              setSubmitting={setSubmitting}
              setResult={setResult}
              setResultBookingId={setResultBookingId}
              rereadTimes={rereadTimes}
              retryTimes={retryTimes}
            />
          )}
        </div>
      </div>

      {submitting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="text-center">
            {/* Both spinners need the "!": redstyle's base.css sets every border colour outside any
                layer, which beats a plain class and leaves a ring in one colour. */}
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-white/10! border-t-white/60!" />
            <div className="mt-4 text-lg text-white">Scheduling...</div>
          </div>
        </div>
      )}
      {result && (
        <ResultMessage
          embedded={embedded}
          message={result}
          bookingId={resultBookingId}
          onClose={() => {
            setResult(null);
            setResultBookingId(null);
          }}
        />
      )}
    </div>
  );
}

function DatePicker({
  title,
  cells,
  selected,
  onSelect,
  onMonth,
  loading,
}: {
  title: string;
  cells: DayCell[];
  selected: string | null;
  onSelect: (date: string) => void;
  onMonth: (direction: number) => void;
  loading: boolean;
}) {
  return (
    <div className="space-y-5 p-2 md:p-0">
      <h2 className="select-none text-xl font-bold text-text-primary">Select a Date &amp; Time</h2>
      <div className="flex items-center justify-between">
        <button onClick={() => onMonth(-1)} className="month-button" aria-label="Previous month">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" className="h-3 w-3">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h3 className="select-none text-2xl font-medium text-text-primary">{title}</h3>
        <button onClick={() => onMonth(1)} className="month-button" aria-label="Next month">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor" className="h-3 w-3">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
      <div className="grid grid-cols-7 gap-2 text-center text-sm font-bold text-text-secondary">
        <div>S</div>
        <div>M</div>
        <div>T</div>
        <div>W</div>
        <div>T</div>
        <div>F</div>
        <div>S</div>
      </div>
      <div className="mb-6 grid grid-cols-7 justify-items-center gap-2 md:mb-0">
        {cells.map((cell) => (
          <button
            key={cell.date}
            className={`aspect-square w-full max-w-12 p-0 text-center ${
              cell.disabled
                ? 'unavailable-date'
                : selected === cell.date
                  ? 'selected-date'
                  : 'available-date'
            } ${cell.inMonth ? '' : 'off-month-date'}`}
            onClick={() => onSelect(cell.date)}
            disabled={cell.disabled || loading}
          >
            {cell.day}
          </button>
        ))}
      </div>
    </div>
  );
}

function TimePicker({
  embedded,
  slug,
  meeting,
  date,
  prettyDate,
  times,
  time,
  setTime,
  loadingTimes,
  degraded,
  calendarConnected,
  guest,
  setSubmitting,
  setResult,
  setResultBookingId,
  rereadTimes,
  retryTimes,
}: {
  slug: string;
  meeting: FlowMeeting;
  date: string;
  prettyDate: string;
  embedded?: boolean;
  times: string[] | null;
  time: string | null;
  setTime: (t: string | null) => void;
  loadingTimes: boolean;
  degraded: boolean;
  calendarConnected: boolean;
  guest: GuestDetails;
  setSubmitting: (b: boolean) => void;
  setResult: (m: string) => void;
  setResultBookingId: (id: string | null) => void;
  rereadTimes: () => void;
  retryTimes: () => void;
}) {
  return (
    <div className="w-full space-y-4 overflow-y-auto p-1" id="time-picker">
      {loadingTimes ? (
        <>
          <p className="text-center text-text-secondary">Loading available times...</p>
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-4 border-border border-t-text-primary!" />
        </>
      ) : (
        <>
          <h3 className="text-lg font-medium text-text-primary">{prettyDate}</h3>
          {degraded && !calendarConnected && (
            <p className="text-xs text-amber-500">
              The host has not connected a calendar yet, so these times reflect appointments booked here only.
            </p>
          )}
          {degraded && calendarConnected && (
            <p className="text-xs text-amber-500">
              Calendar check is unavailable right now, so these times reflect appointments booked here only.
            </p>
          )}
          {embedded && time ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="booking-action rounded-lg bg-accent px-4 py-2 font-medium">{time}</span>
              <button type="button" className="min-h-10 cursor-pointer px-2 text-sm underline underline-offset-4"
                onClick={() => setTime(null)}>Change time</button>
            </div>
          ) : times === null ? (
            <p className="text-sm text-text-secondary">
              Could not load the times.{' '}
              <button type="button" className="cursor-pointer text-text-primary underline underline-offset-4"
                onClick={retryTimes}>Try again</button>
            </p>
          ) : times.length === 0 ? (
            <p className="text-sm text-text-secondary">No times available this day. Try another date.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {times.map((t) => (
                <button
                  key={t}
                  className={`w-full cursor-pointer select-none rounded-lg p-2 transition ${
                    time === t
                      ? 'booking-action text-white'
                      : 'border border-border bg-bg text-text-primary hover:border-[var(--primary-color)]'
                  }`}
                  style={time === t ? { backgroundColor: 'var(--primary-color)' } : undefined}
                  onClick={() => setTime(time === t ? null : t)}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          <div hidden={embedded && !time}>
            <GuestForm
              slug={slug}
              meeting={meeting}
              date={date}
              time={time}
              guest={guest}
              setSubmitting={setSubmitting}
              setResult={setResult}
              setResultBookingId={setResultBookingId}
              rereadTimes={rereadTimes}
            />
          </div>
        </>
      )}
    </div>
  );
}

function GuestForm({
  slug,
  meeting,
  date,
  time,
  guest,
  setSubmitting,
  setResult,
  setResultBookingId,
  rereadTimes,
}: {
  slug: string;
  meeting: FlowMeeting;
  date: string;
  time: string | null;
  guest: GuestDetails;
  setSubmitting: (b: boolean) => void;
  setResult: (m: string) => void;
  setResultBookingId: (id: string | null) => void;
  rereadTimes: () => void;
}) {
  const { name, setName, email, setEmail, phoneNumber, setPhoneNumber, comments, setComments } = guest;
  const [error, setError] = useState<string | null>(null);
  // Without an answer nobody here knows whether the booking was made. The
  // server does, when the same details come again under the same name.
  const attempt = useRef({ details: '', name: '' });

  async function clickSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (name.length < 2) {
      setError('Please enter your name.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (phoneNumber && !isWholePhone(phoneNumber)) {
      setError('Please enter a valid phone number, or clear it.');
      return;
    }
    if (!time || !date) return;
    const input = {
      date,
      time,
      name,
      email,
      phone: phoneNumber,
      comments: comments === false ? '' : comments,
    };
    const details = JSON.stringify(input);
    if (attempt.current.details !== details) attempt.current = { details, name: randomName() };
    setSubmitting(true);
    try {
      const res = await fetch(`/api/public/${slug}/${meeting.link}/book`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, attempt: attempt.current.name }),
      });
      const data = await res.json().catch(() => ({}));
      const pretty = new Date(`${date}T00:00:00`).toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
      });
      if (res.ok && data.booking?.status === 'confirmed') {
        setResultBookingId(data.booking.id ?? null);
        setResult(`Scheduled for ${time} on ${pretty}`);
      } else if (res.ok && data.booking) {
        setResultBookingId(data.booking.id ?? null);
        setResult(
          data.booking.status === 'pending_calendar'
            ? data.booking.calendarError
              ? `Your booking is in for ${time} on ${pretty}. The host has not connected a calendar, so no email invite is coming. Open your booking for the meeting link.`
              : `Your request is in for ${time} on ${pretty}. The calendar invite has not gone out yet, so watch your email for it.`
            : `Your request is in for ${time} on ${pretty}. The calendar invite hit a snag on our side, so watch your email for confirmation.`,
        );
      } else if (res.status === 409) {
        setResultBookingId(null);
        setResult(`That time was just taken. Pick another time and try again.`);
      } else {
        setError(data.error ?? 'Something went wrong. Try again.');
      }
      const booked = res.ok && data.booking;
      if (booked) {
        // The same once more is another booking.
        attempt.current = { details: '', name: '' };
        setName('');
        setEmail('');
        setPhoneNumber('');
        setComments(false);
      }
      if (booked || res.status === 409) rereadTimes();
    } catch {
      setError('Could not reach the server. Try again: you will not be booked twice.');
    } finally {
      setSubmitting(false);
    }
  }

  const ready = !!time && !!date && !!email && !!name;
  return (
    <form className="space-y-2" onSubmit={clickSubmit}>
      <input
        type="text"
        aria-label="Name"
        placeholder="Name"
        className="input-field"
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
      />
      <input
        type="email"
        aria-label="Email"
        placeholder="Email"
        className="input-field"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        required
      />
      <div className="flex space-x-2">
        <input
          type="tel"
          aria-label="Phone Number"
          placeholder="Phone Number"
          className="input-field min-w-0"
          style={{ flex: 2 }}
          value={phoneNumber}
          onChange={(e) => setPhoneNumber(phoneText(e.target.value))}
        />
        {/* Without a type it is the form's first submit button, and Return in a field presses it. */}
        <button
          type="button"
          className="cursor-pointer rounded-lg border border-border p-2 text-text-primary"
          style={{ flex: 1 }}
          onClick={() => setComments(comments !== false ? false : '')}
        >
          Comments <span style={{ color: 'var(--primary-color)' }}>{comments !== false ? '▲' : '▼'}</span>
        </button>
      </div>
      {comments !== false && (
        <textarea
          aria-label="Comments"
          placeholder="Comments"
          className="input-field resize-none"
          value={comments}
          onChange={(e) => setComments(e.target.value)}
          rows={1}
        />
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}
      <button
        className={`w-full cursor-pointer rounded-lg p-3 booking-action font-medium text-white transition hover:brightness-110 ${ready ? '' : 'opacity-50'}`}
        style={{ backgroundColor: 'var(--primary-color)' }}
        disabled={!ready}
        type="submit"
      >
        {time
          ? `Schedule for ${time} on ${new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`
          : 'Select a Time'}
      </button>
      <p className="text-sm text-text-secondary">Time zone: Eastern Time, US &amp; Canada</p>
    </form>
  );
}

function ResultMessage({
  embedded,
  message,
  bookingId,
  onClose,
}: {
  embedded?: boolean;
  message: string;
  bookingId?: string | null;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-border bg-bg-secondary p-8 text-center">
        <div className="text-lg text-text-primary">{message}</div>
        <div className="mt-6 flex items-center justify-center gap-3">
          {bookingId && (
            <a
              href={`/booked/${bookingId}`}
              target={embedded ? '_blank' : undefined}
              rel="noopener noreferrer"
              className="cursor-pointer rounded-xl border border-border px-5 py-2.5 font-medium text-text-primary transition hover:brightness-110"
            >
              View your booking
            </a>
          )}
          <button
            onClick={onClose}
            className="cursor-pointer rounded-xl px-5 py-2.5 booking-action font-medium text-white transition hover:brightness-110"
            style={{ backgroundColor: 'var(--primary-color)' }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
