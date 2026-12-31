'use client';

import { useEffect, useRef, useState } from 'react';

import { formatTimeOfDay, validateAvailabilityWindows, type AvailabilityWindows } from '@redmeet/core';

import { Card, PageHeader } from '../ui';
import { BrandingCard } from './BrandingCard';

interface SelectionEntry {
  connectionId: string;
  calendarId: string;
  email: string;
  summary: string;
}

interface Host {
  slug: string;
  displayName: string;
  bio: string;
  color: string;
  timeZone: string;
  availabilityWindows: AvailabilityWindows;
  calendarIds: string[];
  calendarSelection: SelectionEntry[];
  calendarWriteTarget: { connectionId: string; calendarId: string } | null;
  googleConnectionId: string | null;
  googleConnectionEmail: string | null;
  googleConnectionIds: string[];
  calendarConnected: boolean;
  calendarConnectedAt: string | null;
  bookingUrl: string;
}

interface MeetingType {
  id: string;
  slug: string;
  name: string;
  description: string;
  lengthMinutes: number;
  entryMode: 'open' | 'waiting_room';
  /** Auto record (Epic 9), served resolved by the API. */
  recordAutomatically: boolean;
  /** Behavior settings (Epic 5), served resolved by the API. */
  participantLimit: number;
  openLeadMinutes: number;
  closeLagMinutes: number;
  extensionMinutes: number;
  extensionsAllowed: number;
  active: boolean;
}

/** The settings edited in place, as numbers. */
type NumberSetting =
  | 'participantLimit'
  | 'openLeadMinutes'
  | 'closeLagMinutes'
  | 'extensionMinutes'
  | 'extensionsAllowed';

interface GoogleAccount {
  connectionId: string;
  email: string;
  isDefault: boolean;
  status: string;
}

interface CalendarItem {
  id: string;
  summary: string;
  primary: boolean;
  accessRole: string;
}

interface AccountGroup {
  connectionId: string;
  email: string;
  isDefault: boolean;
  status: string;
  calendars: CalendarItem[];
  error?: string;
}

const inputCls =
  'w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-text-primary placeholder:text-text-secondary/60';
const labelCls = 'mb-1 block text-xs font-medium uppercase tracking-wider text-text-secondary';

const UNREACHABLE = 'Could not reach the server. Try again.';

/** What is typed on this page and saved only by the button of its own card. */
const TYPED = ['slug', 'displayName', 'bio', 'color', 'availabilityWindows'] as const;

/** The text of an error line. `onNew` hears of every new one. */
function useError(onNew: () => void) {
  const [error, setText] = useState<string | null>(null);
  function setError(text: string | null) {
    setText(text);
    if (text) onNew();
  }
  return [error, setError] as const;
}

function pairKey(connectionId: string, calendarId: string): string {
  return `${connectionId}|${calendarId}`;
}

/**
 * Settings: profile (slug, name, bio, brand colour), calendar
 * connection, and meeting types.
 *
 * The calendar connection is per host and self serve: the host links
 * Google in redbtn Connections, mints their own personal access token
 * in redbtn Settings, and pastes it here. redMeet proves the token is
 * theirs, and stores it sealed. From then on their availability and
 * booking writes run under their own credential, across every google
 * account they have linked: the calendar picker spans ALL of their
 * connections, grouped by account, because that is where a real
 * schedule actually lives.
 */
export default function Settings() {
  const [host, setHost] = useState<Host | null>(null);
  const [types, setTypes] = useState<MeetingType[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The lines above the cards and a card's own error are kept in view at
  // the same spot, so only the newest is: an older one stays in its place.
  const [cardErrorNewest, setCardErrorNewest] = useState(false);
  const [error, setError] = useError(() => setCardErrorNewest(false));
  const [draft, setDraft] = useState({
    slug: '',
    name: '',
    description: '',
    lengthMinutes: 30,
    entryMode: 'open' as 'open' | 'waiting_room',
    recordAutomatically: false,
    participantLimit: 10,
    openLeadMinutes: 5,
    closeLagMinutes: 15,
    extensionMinutes: 30,
    extensionsAllowed: 1,
  });

  /** Read the meeting types, and for a page just opened the host too. */
  async function load(opened = false) {
    try {
      const [me, t] = await Promise.all([
        opened && fetch('/api/v0/me').then((r) => (r.ok ? r.json() : Promise.reject(new Error('me')))),
        fetch('/api/v0/meeting-types').then((r) => (r.ok ? r.json() : Promise.reject(new Error('types')))),
      ]);
      if (me) setHost(me.host);
      setTypes(t.meetingTypes ?? []);
    } catch {
      setError('Could not load your settings. Try again in a moment.');
    }
  }

  useEffect(() => {
    void load(true);
  }, []);

  /**
   * A card has saved `sent`. What is typed in the others stays, and so
   * does what was typed in this one while it was being saved.
   */
  function takeSaved(next: Host, sent: Partial<Host> = {}) {
    setHost((now) => ({
      ...next,
      ...(now && Object.fromEntries(TYPED.filter((f) => sent[f] !== now[f]).map((f) => [f, now[f]]))),
    }));
  }

  /** Say that something was saved, for a moment, whichever card it came from. */
  function showSaved(note: string) {
    clearTimeout(savedTimer.current);
    setSaved(note);
    setCardErrorNewest(false);
    savedTimer.current = setTimeout(() => setSaved(null), 2500);
  }

  async function saveProfile(patch: Partial<Host>, note: string) {
    setError(null);
    try {
      const res = await fetch('/api/v0/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not save. Try again.');
        return;
      }
      takeSaved(data.host, patch);
      showSaved(note);
    } catch {
      setError(UNREACHABLE);
    }
  }

  async function addType(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await fetch('/api/v0/meeting-types', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not add that meeting type.');
        return;
      }
    } catch {
      setError(UNREACHABLE);
      return;
    }
    setDraft({
      slug: '',
      name: '',
      description: '',
      lengthMinutes: 30,
      entryMode: 'open',
      recordAutomatically: false,
      participantLimit: 10,
      openLeadMinutes: 5,
      closeLagMinutes: 15,
      extensionMinutes: 30,
      extensionsAllowed: 1,
    });
    await load();
  }

  /** Change or delete a meeting type. False means it did not happen, and the banner says why. */
  async function requestType(id: string, init: RequestInit, fallback: string): Promise<boolean> {
    setError(null);
    try {
      const res = await fetch(`/api/v0/meeting-types/${id}`, init);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? fallback);
        return false;
      }
    } catch {
      setError(UNREACHABLE);
      return false;
    }
    await load();
    return true;
  }

  function patchType(id: string, patch: Record<string, unknown>) {
    return requestType(id, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }, 'Could not save. Try again.');
  }

  /** Save a number when its field is left. A refused one goes back to what is saved. */
  async function saveNumber(input: HTMLInputElement, t: MeetingType, field: NumberSetting) {
    const v = Number(input.value);
    if (v === t[field]) return;
    if (!(await patchType(t.id, { [field]: v }))) input.value = String(t[field]);
  }

  async function deleteType(id: string) {
    await requestType(id, { method: 'DELETE' }, 'Could not delete that meeting type.');
  }

  if (!host) {
    return (
      <>
        <PageHeader title="Settings" />
        {error ? (
          <Card>
            <p className="text-sm text-text-secondary">{error}</p>
          </Card>
        ) : (
          <p className="text-sm text-text-secondary">Loading...</p>
        )}
      </>
    );
  }

  return (
    <>
      <PageHeader title="Settings" sub="Your public page, your calendar, your meeting types." />
      {/* Kept in view: on a phone the button that was pressed can be
          several screens below this. Solid, since the page scrolls
          behind it. */}
      <div className={`${cardErrorNewest ? '' : 'sticky'} top-[69px] z-30 md:top-4`}>
        {error && (
          <p className="mb-4 rounded-lg border border-accent/40 bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg-primary))] px-3 py-2 text-sm">{error}</p>
        )}
        {saved && (
          <p className="mb-4 rounded-lg border border-border bg-bg-secondary px-3 py-2 text-sm">{saved}</p>
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="mb-4 font-semibold">Booking page</h3>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void saveProfile(
                {
                  slug: host.slug,
                  displayName: host.displayName,
                  bio: host.bio,
                  color: host.color,
                },
                'Booking page saved.',
              );
            }}
          >
            <div>
              <label className={labelCls} htmlFor="slug">Your link slug</label>
              <div className="flex items-center gap-2">
                <span className="text-sm text-text-secondary">meet.redbtn.io/</span>
                <input
                  id="slug"
                  className={inputCls}
                  value={host.slug}
                  onChange={(e) => setHost({ ...host, slug: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className={labelCls} htmlFor="displayName">Display name</label>
              <input
                id="displayName"
                className={inputCls}
                value={host.displayName}
                onChange={(e) => setHost({ ...host, displayName: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="bio">Bio, shown on your booking page</label>
              <textarea
                id="bio"
                className={inputCls}
                rows={3}
                value={host.bio}
                onChange={(e) => setHost({ ...host, bio: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="color">Brand colour</label>
              <div className="flex items-center gap-3">
                <input
                  id="color"
                  type="color"
                  className="h-10 w-14 cursor-pointer rounded border border-border bg-bg"
                  value={host.color}
                  onChange={(e) => setHost({ ...host, color: e.target.value })}
                />
                <span className="font-mono text-sm text-text-secondary">{host.color}</span>
              </div>
            </div>
            <button type="submit" className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98]">
              Save page
            </button>
          </form>
        </Card>

        <CalendarCard
          host={host}
          setHost={(h) => takeSaved(h)}
          onSaved={showSaved}
          onError={() => setCardErrorNewest(true)}
          errorInView={cardErrorNewest}
        />

        <HoursCard
          host={host}
          setHost={(h) => takeSaved(h, { availabilityWindows: host.availabilityWindows })}
          onSaved={showSaved}
          onError={() => setCardErrorNewest(true)}
          errorInView={cardErrorNewest}
        />
        <BrandingCard name={host.displayName} color={host.color} bookingUrl={host.bookingUrl} />
      </div>

      <Card className="mt-6">
        <h3 className="mb-4 font-semibold">Meeting types</h3>
        <div className="space-y-3">
          {types.map((t) => (
            <div
              key={t.id}
              className="flex flex-wrap items-center gap-3 rounded-xl border border-border px-4 py-3"
            >
              <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                <p className="truncate text-sm font-medium">
                  {t.name}
                  <span className="ml-2 font-mono text-xs text-text-secondary">
                    /{host.slug}/{t.slug}
                  </span>
                </p>
                <p className="truncate text-xs text-text-secondary">
                  {t.lengthMinutes} min{t.description ? `, ${t.description}` : ''}
                  {t.entryMode === 'waiting_room' ? ', waiting room' : ''}
                  {t.recordAutomatically ? ', records automatically' : ''}
                  {`, up to ${t.participantLimit} people`}
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs text-text-secondary">
                Entry
                <select
                  aria-label={`Entry mode for ${t.name}`}
                  className="rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  value={t.entryMode ?? 'open'}
                  onChange={(e) => void patchType(t.id, { entryMode: e.target.value })}
                >
                  <option value="open">Open entry</option>
                  <option value="waiting_room">Waiting room</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-xs text-text-secondary">
                <input
                  type="checkbox"
                  checked={t.active}
                  onChange={(e) => void patchType(t.id, { active: e.target.checked })}
                />
                Bookable
              </label>
              <button
                onClick={() => {
                  if (window.confirm(`Delete ${t.name}? Meetings already booked keep working.`)) {
                    void deleteType(t.id);
                  }
                }}
                className="text-xs text-text-secondary underline-offset-4 hover:text-text-primary hover:underline"
              >
                Delete
              </button>
              <div className="flex w-full flex-wrap items-center gap-3 text-xs text-text-secondary">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Record automatically for ${t.name}`}
                    checked={t.recordAutomatically}
                    onChange={(e) => void patchType(t.id, { recordAutomatically: e.target.checked })}
                  />
                  Record automatically
                </label>
                <label className="flex items-center gap-2">
                  People (max)
                  <input
                    type="number"
                    min={2}
                    max={50}
                    aria-label={`Participant limit for ${t.name}`}
                    key={`${t.id}-pl-${t.participantLimit}`}
                    defaultValue={t.participantLimit}
                    onBlur={(e) => void saveNumber(e.target, t, 'participantLimit')}
                    className="w-16 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  />
                </label>
                <label className="flex items-center gap-2">
                  Room opens (min before)
                  <input
                    type="number"
                    min={0}
                    max={180}
                    aria-label={`Opens minutes before for ${t.name}`}
                    key={`${t.id}-ol-${t.openLeadMinutes}`}
                    defaultValue={t.openLeadMinutes}
                    onBlur={(e) => void saveNumber(e.target, t, 'openLeadMinutes')}
                    className="w-16 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  />
                </label>
                <label className="flex items-center gap-2">
                  Room closes (min after)
                  <input
                    type="number"
                    min={0}
                    max={720}
                    aria-label={`Closes minutes after for ${t.name}`}
                    key={`${t.id}-cl-${t.closeLagMinutes}`}
                    defaultValue={t.closeLagMinutes}
                    onBlur={(e) => void saveNumber(e.target, t, 'closeLagMinutes')}
                    className="w-16 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  />
                </label>
                <label className="flex items-center gap-2">
                  Extension (min)
                  <input
                    type="number"
                    min={1}
                    max={240}
                    aria-label={`Extension minutes for ${t.name}`}
                    key={`${t.id}-em-${t.extensionMinutes}`}
                    defaultValue={t.extensionMinutes}
                    onBlur={(e) => void saveNumber(e.target, t, 'extensionMinutes')}
                    className="w-16 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  />
                </label>
                <label className="flex items-center gap-2">
                  Extensions allowed
                  <input
                    type="number"
                    min={0}
                    max={10}
                    aria-label={`Extensions allowed for ${t.name}`}
                    key={`${t.id}-ea-${t.extensionsAllowed}`}
                    defaultValue={t.extensionsAllowed}
                    onBlur={(e) => void saveNumber(e.target, t, 'extensionsAllowed')}
                    className="w-16 rounded-lg border border-border bg-bg px-2 py-1.5 text-xs text-text-primary"
                  />
                </label>
                <span>These apply to new bookings. Bookings already made keep the numbers they were booked with.</span>
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={addType} className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <input
            className={inputCls}
            placeholder="Name, e.g. Deep dive"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            required
          />
          <input
            className={inputCls}
            placeholder="Link, e.g. deep-dive"
            value={draft.slug}
            onChange={(e) => setDraft({ ...draft, slug: e.target.value })}
            required
          />
          <input
            className={inputCls}
            placeholder="Description"
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
          <input
            className={inputCls}
            type="number"
            min={5}
            max={480}
            step={5}
            value={draft.lengthMinutes}
            onChange={(e) => setDraft({ ...draft, lengthMinutes: Number(e.target.value) })}
            required
          />
          <select
            aria-label="Entry mode for the new meeting type"
            className={inputCls}
            value={draft.entryMode}
            onChange={(e) => setDraft({ ...draft, entryMode: e.target.value as 'open' | 'waiting_room' })}
          >
            <option value="open">Open entry</option>
            <option value="waiting_room">Waiting room</option>
          </select>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            People (max)
            <input
              className={inputCls}
              type="number"
              min={2}
              max={50}
              aria-label="Participant limit for the new meeting type"
              value={draft.participantLimit}
              onChange={(e) => setDraft({ ...draft, participantLimit: Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Opens (min before)
            <input
              className={inputCls}
              type="number"
              min={0}
              max={180}
              aria-label="Opens minutes before for the new meeting type"
              value={draft.openLeadMinutes}
              onChange={(e) => setDraft({ ...draft, openLeadMinutes: Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Closes (min after)
            <input
              className={inputCls}
              type="number"
              min={0}
              max={720}
              aria-label="Closes minutes after for the new meeting type"
              value={draft.closeLagMinutes}
              onChange={(e) => setDraft({ ...draft, closeLagMinutes: Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Extension (min)
            <input
              className={inputCls}
              type="number"
              min={1}
              max={240}
              aria-label="Extension minutes for the new meeting type"
              value={draft.extensionMinutes}
              onChange={(e) => setDraft({ ...draft, extensionMinutes: Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Extensions allowed
            <input
              className={inputCls}
              type="number"
              min={0}
              max={10}
              aria-label="Extensions allowed for the new meeting type"
              value={draft.extensionsAllowed}
              onChange={(e) => setDraft({ ...draft, extensionsAllowed: Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <input
              type="checkbox"
              aria-label="Record automatically for the new meeting type"
              checked={draft.recordAutomatically}
              onChange={(e) => setDraft({ ...draft, recordAutomatically: e.target.checked })}
            />
            Record automatically
          </label>
          <button type="submit" className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98]">
            Add type
          </button>
        </form>
      </Card>
    </>
  );
}

function CalendarCard({
  host,
  setHost,
  onSaved,
  onError,
  errorInView,
}: {
  host: Host;
  setHost: (h: Host) => void;
  onSaved: (note: string) => void;
  onError: () => void;
  errorInView: boolean;
}) {
  const [groups, setGroups] = useState<AccountGroup[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [writeKey, setWriteKey] = useState('');
  const [token, setToken] = useState('');
  const [accounts, setAccounts] = useState<GoogleAccount[] | null>(null);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [flowError, setFlowError] = useError(onError);
  const [creating, setCreating] = useState(false);
  const [newCalAccount, setNewCalAccount] = useState('');
  const [newCalName, setNewCalName] = useState('redMeet bookings');
  const [createBusy, setCreateBusy] = useState(false);

  // Load every connection and its calendars, plus the stored
  // selection, whenever the connection state changes. The server
  // forward-migrates legacy records as part of this read, so what is
  // ticked here is what availability uses.
  useEffect(() => {
    if (!host.calendarConnected) {
      setGroups(null);
      setSelected([]);
      setWriteKey('');
      return;
    }
    let live = true;
    fetch('/api/v0/calendar/calendars')
      .then((r) => r.json())
      .then((data) => {
        if (!live) return;
        const sel: SelectionEntry[] = data.selection ?? host.calendarSelection ?? [];
        // An account that cannot be read lists nothing. What is ticked
        // there still blocks slots, and stays as it is until it can be read.
        setGroups(
          ((data.accounts ?? []) as AccountGroup[]).map((group) =>
            group.error
              ? {
                  ...group,
                  calendars: sel
                    .filter((e) => e.connectionId === group.connectionId)
                    .map((e) => ({ id: e.calendarId, summary: e.summary, primary: false, accessRole: '' })),
                }
              : group,
          ),
        );
        setGroupsError(data.error ?? null);
        setSelected(sel.map((e) => pairKey(e.connectionId, e.calendarId)));
        const wt = data.writeTarget ?? host.calendarWriteTarget;
        setWriteKey(wt ? pairKey(wt.connectionId, wt.calendarId) : '');
      })
      .catch(() => {
        if (!live) return;
        setGroups([]);
        setGroupsError('Could not load your calendars. Try again.');
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host.calendarConnected]);

  async function validateToken() {
    setFlowError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/v0/calendar/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFlowError(data.error ?? 'That token was not accepted.');
        return;
      }
      if (!data.accounts?.length) {
        setFlowError(data.error ?? 'No google accounts are linked to your redbtn account yet.');
        return;
      }
      setAccounts(data.accounts);
      const def = data.accounts.find((a: GoogleAccount) => a.isDefault) ?? data.accounts[0];
      setPicked(def.connectionId);
    } catch {
      setFlowError(UNREACHABLE);
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    setFlowError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/v0/calendar/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim(), connectionId: picked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFlowError(data.error ?? 'Could not connect. Try again.');
        return;
      }
      setHost(data.host);
      setToken('');
      setAccounts(null);
      onSaved('Calendar connected.');
    } catch {
      setFlowError(UNREACHABLE);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setFlowError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/v0/calendar/connect', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFlowError(data.error ?? 'Could not disconnect. Try again.');
        return;
      }
      setHost(data.host);
      onSaved('Calendar disconnected.');
    } catch {
      setFlowError(UNREACHABLE);
    } finally {
      setBusy(false);
    }
  }

  function togglePair(key: string, on: boolean) {
    const next = on ? [...selected, key] : selected.filter((k) => k !== key);
    setSelected(next);
    if (!on && writeKey === key) {
      setWriteKey(next[0] ?? '');
    }
    if (on && !next.includes(writeKey)) {
      setWriteKey(writeKey || key);
    }
  }

  function pickedEntries(): SelectionEntry[] {
    const entries: SelectionEntry[] = [];
    for (const group of groups ?? []) {
      for (const cal of group.calendars) {
        if (selected.includes(pairKey(group.connectionId, cal.id))) {
          entries.push({
            connectionId: group.connectionId,
            calendarId: cal.id,
            email: group.email,
            summary: cal.summary,
          });
        }
      }
    }
    return entries;
  }

  async function saveCalendars(e: React.FormEvent) {
    e.preventDefault();
    setFlowError(null);
    const entries = pickedEntries();
    if (!entries.length) {
      setFlowError('Tick at least one calendar to block slots, or disconnect your calendar.');
      return;
    }
    const wtEntry =
      entries.find((en) => pairKey(en.connectionId, en.calendarId) === writeKey) ?? entries[0]!;
    try {
      const res = await fetch('/api/v0/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          calendarSelection: {
            calendars: entries,
            writeTarget: { connectionId: wtEntry.connectionId, calendarId: wtEntry.calendarId },
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setHost(data.host);
        const keys = (list: SelectionEntry[]) =>
          list.map((en) => pairKey(en.connectionId, en.calendarId)).sort();
        const saved = keys(data.host.calendarSelection);
        if (saved.join() === keys(entries).join()) return onSaved('Calendar settings saved.');
        const wt = data.host.calendarWriteTarget;
        setSelected(saved);
        setWriteKey(pairKey(wt.connectionId, wt.calendarId));
        setFlowError('Saved. One of your accounts cannot be read right now, so nothing has changed there.');
      } else {
        setFlowError(data.error ?? 'Could not save calendar settings.');
      }
    } catch {
      setFlowError(UNREACHABLE);
    }
  }

  function openCreate() {
    setFlowError(null);
    const writeConn = writeKey.split('|')[0];
    const readable = groups?.filter((g) => !g.error);
    const fallback =
      readable?.find((g) => g.connectionId === writeConn) ??
      readable?.find((g) => g.isDefault) ??
      readable?.[0];
    setNewCalAccount(fallback?.connectionId ?? '');
    setCreating(true);
  }

  async function createNewCalendar() {
    setFlowError(null);
    const name = newCalName.trim();
    if (!name) {
      setFlowError('Give the new calendar a name.');
      return;
    }
    if (!newCalAccount) {
      setFlowError('Pick which account the new calendar lives on.');
      return;
    }
    setCreateBusy(true);
    try {
      const res = await fetch('/api/v0/calendar/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: newCalAccount, summary: name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFlowError(data.error ?? 'Could not create that calendar. Try again.');
        return;
      }
      const cal = data.calendar as {
        connectionId: string;
        calendarId: string;
        summary: string;
      };
      const key = pairKey(cal.connectionId, cal.calendarId);
      setGroups((prev) =>
        (prev ?? []).map((g) =>
          g.connectionId === cal.connectionId
            ? {
                ...g,
                calendars: [
                  ...g.calendars,
                  { id: cal.calendarId, summary: cal.summary, primary: false, accessRole: 'owner' },
                ],
              }
            : g,
        ),
      );
      // Tick the new calendar and make it the write target locally,
      // the same local-until-Save pattern as every other change in
      // this card. The profile route keeps the write target inside
      // the ticked set, so its own bookings block slots from here.
      setSelected((prev) => (prev.includes(key) ? prev : [...prev, key]));
      setWriteKey(key);
      setCreating(false);
      setNewCalName('redMeet bookings');
      onSaved('Calendar created and picked as the write target. Press Save calendar to keep it.');
    } catch {
      setFlowError(UNREACHABLE);
    } finally {
      setCreateBusy(false);
    }
  }

  const entriesNow = pickedEntries();

  return (
    <Card>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="font-semibold">Calendar</h3>
        {host.calendarConnected ? (
          <span className="rounded-full border border-border px-2.5 py-1 text-xs text-text-secondary">
            Connected
          </span>
        ) : (
          <span className="rounded-full border border-accent/40 bg-accent/10 px-2.5 py-1 text-xs font-medium">
            Calendar not connected
          </span>
        )}
      </div>

      {flowError && (
        <p className={`${errorInView ? 'sticky' : ''} top-[69px] z-30 mb-4 rounded-lg border border-accent/40 bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg-secondary))] px-3 py-2 text-sm md:top-4`}>{flowError}</p>
      )}

      {host.calendarConnected ? (
        <form className="space-y-4" onSubmit={saveCalendars}>
          <p className="text-sm text-text-secondary">
            Connected as{' '}
            <span className="text-text-primary">{host.googleConnectionEmail ?? 'your google account'}</span>
            {groups && groups.length > 1 ? (
              <>, with {groups.length} google accounts linked under your redbtn credential</>
            ) : null}
            . Availability is read from every calendar you tick below, across all of your
            linked accounts, and bookings are written to the one calendar you pick as the
            write target.
          </p>
          <div>
            <span className={labelCls}>Calendars that block slots</span>
            {groups === null ? (
              <p className="text-sm text-text-secondary">Loading your calendars...</p>
            ) : groups.length === 0 ? (
              <p className="text-sm text-text-secondary">
                {groupsError ?? 'No google accounts came back under your credential.'}
              </p>
            ) : (
              <div className="space-y-4">
                {groups.map((group) => (
                  <div key={group.connectionId}>
                    <p className="mb-1.5 text-sm font-medium">
                      {group.email}
                      {group.isDefault ? (
                        <span className="ml-2 text-xs font-normal text-text-secondary">(default)</span>
                      ) : null}
                    </p>
                    {group.error ? (
                      <p className="mb-1.5 text-xs text-text-secondary">
                        {group.error}
                        {group.calendars.length
                          ? '. What you ticked here before still counts, and can be changed once the list is back:'
                          : ''}
                      </p>
                    ) : group.calendars.length === 0 ? (
                      <p className="text-xs text-text-secondary">No calendars on this account.</p>
                    ) : null}
                    {group.calendars.length > 0 && (
                      <div className="space-y-1.5">
                        {group.calendars.map((c) => {
                          const key = pairKey(group.connectionId, c.id);
                          return (
                            <label key={key} className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                disabled={!!group.error}
                                checked={selected.includes(key)}
                                onChange={(e) => togglePair(key, e.target.checked)}
                              />
                              <span className="truncate">
                                {c.summary}
                                {c.primary ? ' (primary)' : ''}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
                <p className="text-xs text-text-secondary">
                  Busy time on any ticked calendar closes those slots, whichever account
                  the calendar lives on.
                </p>
              </div>
            )}
          </div>
          <div>
            <label className={labelCls} htmlFor="writeTarget">Bookings are written to</label>
            <select
              id="writeTarget"
              className={inputCls}
              value={writeKey}
              onChange={(e) => setWriteKey(e.target.value)}
            >
              {entriesNow.length === 0 ? (
                <option value="">Tick a calendar first</option>
              ) : (
                entriesNow.map((en) => (
                  <option key={pairKey(en.connectionId, en.calendarId)} value={pairKey(en.connectionId, en.calendarId)}>
                    {en.summary} ({en.email})
                  </option>
                ))
              )}
            </select>
          </div>
          {creating ? (
            <div className="space-y-3 rounded-xl border border-border px-4 py-3">
              <div>
                <label className={labelCls} htmlFor="newCalAccount">New calendar lives on</label>
                <select
                  id="newCalAccount"
                  className={inputCls}
                  value={newCalAccount}
                  onChange={(e) => setNewCalAccount(e.target.value)}
                >
                  {(groups ?? []).filter((g) => !g.error).map((g) => (
                    <option key={g.connectionId} value={g.connectionId}>
                      {g.email}
                      {g.isDefault ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls} htmlFor="newCalName">Calendar name</label>
                <input
                  id="newCalName"
                  className={inputCls}
                  value={newCalName}
                  maxLength={200}
                  onChange={(e) => setNewCalName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void createNewCalendar();
                    }
                  }}
                />
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void createNewCalendar()}
                  disabled={createBusy || !newCalName.trim()}
                  className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
                >
                  {createBusy ? 'Creating...' : 'Create calendar'}
                </button>
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  disabled={createBusy}
                  className="rounded-xl border border-border px-4 py-2 text-sm text-text-secondary transition hover:text-text-primary disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                onClick={openCreate}
                className="text-sm text-text-secondary underline-offset-4 hover:text-text-primary hover:underline"
              >
                Create new calendar
              </button>
              <p className="mt-1 text-xs text-text-secondary">
                Make a fresh calendar on one of your accounts, for example one just for
                redMeet bookings, without leaving this page.
              </p>
            </div>
          )}
          <p className="text-xs text-text-secondary">
            Time zone: {host.timeZone}. Booking windows: weekdays{' '}
            {formatTimeOfDay(host.availabilityWindows.weekday.start)} to{' '}
            {formatTimeOfDay(host.availabilityWindows.weekday.end)}, weekends{' '}
            {formatTimeOfDay(host.availabilityWindows.weekend.start)} to{' '}
            {formatTimeOfDay(host.availabilityWindows.weekend.end)}, 30 minute slots.
            Change them in the Hours card.
          </p>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98]">
              Save calendar
            </button>
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={busy}
              className="rounded-xl border border-border px-5 py-2.5 text-sm text-text-secondary transition hover:text-text-primary disabled:opacity-50"
            >
              Disconnect
            </button>
          </div>
        </form>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-text-secondary">
            Until you connect, guests see times from your redMeet bookings only, and new
            bookings are recorded here without a calendar invite. Connect your own google
            calendar so availability and invites run on it:
          </p>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-text-secondary">
            <li>
              Link your google account in{' '}
              <a
                href="https://app.redbtn.io/connections"
                target="_blank"
                rel="noreferrer"
                className="text-text-primary underline underline-offset-4"
              >
                redbtn Connections
              </a>
              , if you have not already.
            </li>
            <li>
              Create a personal access token in{' '}
              <a
                href="https://app.redbtn.io/settings"
                target="_blank"
                rel="noreferrer"
                className="text-text-primary underline underline-offset-4"
              >
                redbtn Settings
              </a>{' '}
              (the Tokens panel; full access, or at least the Connections scope).
            </li>
            <li>Paste the token here. redMeet checks it is yours, then lists your google accounts.</li>
          </ol>
          <div>
            <label className={labelCls} htmlFor="pat">Your redbtn personal access token</label>
            <input
              id="pat"
              type="password"
              autoComplete="off"
              className={inputCls}
              placeholder="rpat_..."
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setAccounts(null);
              }}
            />
            <p className="mt-1 text-xs text-text-secondary">
              Stored encrypted on the server, used only to read your availability and write
              your booking events. Revoke it any time in redbtn Settings.
            </p>
          </div>
          {!accounts ? (
            <button
              type="button"
              onClick={() => void validateToken()}
              disabled={busy || token.trim().length < 10}
              className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
            >
              {busy ? 'Checking...' : 'Check token'}
            </button>
          ) : (
            <>
              <div>
                <label className={labelCls} htmlFor="accountPick">Google account to book against</label>
                <select
                  id="accountPick"
                  className={inputCls}
                  value={picked}
                  onChange={(e) => setPicked(e.target.value)}
                >
                  {accounts.map((a) => (
                    <option key={a.connectionId} value={a.connectionId}>
                      {a.email}
                      {a.isDefault ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-text-secondary">
                  This becomes your default account. After connecting you can tick
                  calendars on every linked account, not just this one.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void connect()}
                disabled={busy || !picked}
                className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
              >
                {busy ? 'Connecting...' : 'Connect this account'}
              </button>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/**
 * Booking hours: the host's own weekday and weekend windows. Guests
 * only ever see slots inside these, in the host's time zone. The
 * defaults are the original app's hours; saving replaces them whole.
 */
function HoursCard({
  host,
  setHost,
  onSaved,
  onError,
  errorInView,
}: {
  host: Host;
  setHost: (h: Host) => void;
  onSaved: (note: string) => void;
  onError: () => void;
  errorInView: boolean;
}) {
  const [draft, setDraft] = useState<AvailabilityWindows>(host.availabilityWindows);
  const [error, setError] = useError(onError);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(host.availabilityWindows);
  }, [host.availabilityWindows]);

  function setDay(day: 'weekday' | 'weekend', edge: 'start' | 'end', value: string) {
    setDraft((d) => ({ ...d, [day]: { ...d[day], [edge]: value } }));
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const invalid = validateAvailabilityWindows(draft);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/v0/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ availabilityWindows: draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? 'Could not save your hours. Try again.');
        return;
      }
      setHost(data.host);
      onSaved('Booking hours saved.');
    } catch {
      setError(UNREACHABLE);
    } finally {
      setBusy(false);
    }
  }

  const rows = [
    { day: 'weekday' as const, title: 'Weekdays', sub: 'Monday to Friday' },
    { day: 'weekend' as const, title: 'Weekends', sub: 'Saturday and Sunday' },
  ];

  return (
    <Card>
      <h3 className="mb-4 font-semibold">Booking hours</h3>
      {error && (
        <p className={`${errorInView ? 'sticky' : ''} top-[69px] z-30 mb-4 rounded-lg border border-accent/40 bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg-secondary))] px-3 py-2 text-sm md:top-4`}>{error}</p>
      )}
      <form className="space-y-5" onSubmit={save}>
        <p className="text-sm text-text-secondary">
          Guests can only book inside these hours, in your time zone ({host.timeZone}).
          Times fall on the hour or half hour, and slots are 30 minutes.
        </p>
        {rows.map((row) => (
          <div key={row.day}>
            <p className="text-sm font-medium">{row.title}</p>
            <p className="mb-2 text-xs text-text-secondary">{row.sub}</p>
            {/* appearance-none: on an iPhone a native time field comes out
                wider than its column, and the two overlap. */}
            <div className="flex items-end gap-3">
              <div className="flex-1">
                <label className={labelCls} htmlFor={`${row.day}Start`}>From</label>
                <input
                  id={`${row.day}Start`}
                  type="time"
                  step={1800}
                  className={`${inputCls} appearance-none`}
                  value={draft[row.day].start}
                  disabled={busy}
                  onChange={(e) => setDay(row.day, 'start', e.target.value)}
                  required
                />
              </div>
              <div className="flex-1">
                <label className={labelCls} htmlFor={`${row.day}End`}>To</label>
                <input
                  id={`${row.day}End`}
                  type="time"
                  step={1800}
                  className={`${inputCls} appearance-none`}
                  value={draft[row.day].end}
                  disabled={busy}
                  onChange={(e) => setDay(row.day, 'end', e.target.value)}
                  required
                />
              </div>
            </div>
          </div>
        ))}
        <button
          type="submit"
          disabled={busy}
          className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white transition hover:brightness-110 active:scale-[0.98] disabled:opacity-50"
        >
          {busy ? 'Saving...' : 'Save hours'}
        </button>
      </form>
    </Card>
  );
}
