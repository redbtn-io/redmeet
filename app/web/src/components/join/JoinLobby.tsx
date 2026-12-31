'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DisconnectReason, LocalVideoTrack, Room, RoomEvent, type LocalTrack } from 'livekit-client';
import { ChevronDown, Mic, MicOff, Sparkles, Video, VideoOff } from 'lucide-react';

import {
  applyBlur,
  blurSupported,
  createBlurProcessor,
  loadBlurPreference,
  saveBlurPreference,
} from '@/lib/background-blur';
import {
  loadDeviceMemory,
  saveDeviceMemory,
} from '@/lib/device-memory';
import { endMeeting, NOT_ENDED } from '@/lib/end-meeting';
import {
  deviceFailureDetail,
  deviceFailureNotice,
  enableJoinDevice,
  errorNameOf,
  failureTypeForUncodedThrow,
  MeetingDevices,
  type DeviceFailure,
  type JoinPhase,
} from '@/lib/join-devices';
import { colorForIdentity, initialsFor } from '@/lib/room-ui';
import { MeetingRoom } from './MeetingRoom';

/**
 * The join flow (Epic 2): lobby, device check, connect, and the
 * room itself.
 *
 * The lobby is story 2.2: meeting name, host, and time up top;
 * the guest's own camera and mic preview with on and off toggles;
 * mic, camera, and speaker pickers listing the browser's real
 * devices; and a permission denied state in plain words with a
 * join audio only or listen only path out of it.
 *
 * Joining mints through the Epic 1 endpoints, and ONLY through
 * them: the guest endpoint with the join token for guests, the
 * session gated owner scoped endpoint for the host. The window
 * (opens 5 minutes before, closes at roomExpiresAt) is enforced
 * at that mint, and the error codes come back here to be turned
 * into plain words.
 *
 * What renders after connect is the real room (Epic 3): the
 * MeetingRoom component owns the grid, the controls, device
 * switching, screen share, and connection quality while the
 * participant is in the room. This component keeps owning the
 * path in and out: the lobby, the mint, the connect, the left
 * screen, and the failed screen with its retry when a
 * connection drops for good or the meeting infrastructure
 * cannot be reached at all.
 *
 * Epic 4 adds the waiting room (feature 4.3) and the removed
 * state (feature 4.2). In a waiting room meeting the guest
 * asks first: the ask mints nothing, the lobby polls the
 * join-info endpoint for the host's decision, and only an
 * admitted guest gets the Join button, with the mint
 * enforcing the same rule server side. A guest the host
 * removes lands on a removed screen, told apart from a
 * dropped guest and from an ended meeting by asking
 * join-info what actually happened on the way out.
 *
 * Epic 5 completes the error state set and the reporting.
 * A full meeting is its own screen now (the mint answers
 * room_full at the booking's participant limit), distinct
 * from ended and from unreachable. And the client reports
 * what only it can know to the join-events endpoint: a
 * participant connected, a participant left on purpose, a
 * browser blocked the camera or mic, a connect died for
 * good. Those reports are the client half of the failure
 * vocabulary in the server logs.
 *
 * The Nov 20, 2026 fix: a device that will not turn on
 * after a successful connect no longer ends the join. The
 * person joins with the device off, the failure is
 * reported as device_enable_failed with the device and
 * the error name, and only a connect that itself fails is
 * reported as livekit_unreachable.
 */

export interface JoinLobbyProps {
  bookingId: string;
  mode: 'host' | 'guest';
  guestToken: string | null;
  meetingName: string;
  hostName: string;
  initialName: string;
  dateLabel: string;
  timeLabel: string;
  opensAt: string;
  closesAt: string;
  /**
   * The same two moments in words, in the host's zone like the
   * two labels above. Formatted on the server and passed in,
   * because the server and the browser each have a zone of
   * their own and would never agree.
   */
  opensLabel: string;
  closesLabel: string;
  /** Entry mode carried on the booking (Epic 4, feature 4.3). */
  entryMode: 'open' | 'waiting_room';
  /** Booked or instant (Epic 8). Defaults to booked. */
  kind?: 'booked' | 'instant';
  /**
   * The share link for an instant meeting, shown to the host
   * in the lobby and carried into the room (Epic 8). Null for
   * guests and for booked meetings.
   */
  inviteUrl?: string | null;
  /**
   * Auto record (Epic 9): the meeting records automatically.
   * The lobby says so before anyone joins, so the notice
   * lands before the recording does.
   */
  willRecord?: boolean;
}

type Screen = 'lobby' | 'connecting' | 'inroom' | 'left' | 'gone' | 'failed' | 'removed';
type PreviewState = 'starting' | 'ready' | 'denied' | 'unavailable';
type Admission = 'none' | 'waiting' | 'admitted' | 'denied';
type BlurProcessor = Awaited<ReturnType<typeof createBlurProcessor>>;

/** True when it was ended, and when only its time is up and whoever is in it goes on. */
const CLOSED = 'The room for this meeting has closed, so nobody can join it any more.';

export interface JoinInfo {
  phase?: string;
  admissionState?: Admission;
  removed?: boolean;
  ended?: boolean;
  recording?: { status: string; startedAt: string | null };
}

export function JoinLobby(props: JoinLobbyProps) {
  const { bookingId, mode, guestToken, opensAt, closesAt, opensLabel, closesLabel } = props;
  const waitingRoom = mode === 'guest' && props.entryMode === 'waiting_room';
  const isInstant = props.kind === 'instant';
  const router = useRouter();
  const [inviteCopied, setInviteCopied] = useState(false);

  /**
   * The guest key (Epic 8): on an instant meeting the link is
   * shared, so THIS guest is identified by a key their browser
   * makes once and keeps in local storage for the meeting. It
   * rides on every guest call (join-info, waiting room, the
   * mint, event reports), which is what makes a dropped guest
   * rejoin as themselves while a different person on the same
   * link takes a different seat.
   */
  const guestKeyRef = useRef<string | null>(null);
  const guestKey = useCallback((): string | null => {
    if (!isInstant || mode !== 'guest') return null;
    if (guestKeyRef.current) return guestKeyRef.current;
    const storageKey = `redmeet.guestKey.${bookingId}`;
    let key: string | null = null;
    try {
      key = window.localStorage.getItem(storageKey);
      if (!key) {
        key = window.crypto.randomUUID();
        window.localStorage.setItem(storageKey, key);
      }
    } catch {
      key = key ?? window.crypto.randomUUID();
    }
    guestKeyRef.current = key;
    return key;
  }, [isInstant, mode, bookingId]);

  const [screen, setScreen] = useState<Screen>('lobby');
  const [goneMessage, setGoneMessage] = useState('');
  const [full, setFull] = useState(false);
  const [failedMessage, setFailedMessage] = useState('');
  /** The host's connection is gone, and the meeting goes on without them. */
  const [goesOn, setGoesOn] = useState(false);
  const [ending, setEnding] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [name, setName] = useState(props.initialName);
  const [roomNonce, setRoomNonce] = useState(0);
  const [admission, setAdmission] = useState<Admission>('none');
  const [admissionBusy, setAdmissionBusy] = useState(false);

  const [previewState, setPreviewState] = useState<PreviewState>('starting');
  const [camOn, setCamOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [cams, setCams] = useState<MediaDeviceInfo[]>([]);
  const [speakers, setSpeakers] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState('');
  const [camId, setCamId] = useState('');
  const [speakerId, setSpeakerId] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [previewNonce, setPreviewNonce] = useState(0);
  // Background blur: the wish (remembered in this browser, read
  // after mount so the server render never guesses it), whether
  // the browser can do it, and a notice the join hands the room.
  const [blurOn, setBlurOn] = useState(false);
  const [blurAvailable, setBlurAvailable] = useState(false);
  const [joinNotice, setJoinNotice] = useState<string | null>(null);

  const [, setClockTick] = useState(0);

  const previewStreamRef = useRef<MediaStream | null>(null);
  // The preview camera as a LiveKit track, so the same blur
  // processor the room uses can run on the preview.
  const previewTrackRef = useRef<LocalVideoTrack | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const levelAudioRef = useRef<{ ctx: AudioContext; raf: number } | null>(null);
  // Counts the requests for a preview. An answer to an older
  // one than the last is for nobody.
  const previewRunRef = useRef(0);
  const roomRef = useRef<Room | null>(null);
  const devicesRef = useRef<MeetingDevices<LocalTrack, BlurProcessor> | null>(null);
  // Counts the joins, and moves on when one is over: what a
  // join waited for can come long after the person has left.
  const joinRunRef = useRef(0);
  const intentionalLeaveRef = useRef(false);
  const joinedReportedRef = useRef(false);
  const blockedReportedRef = useRef(false);

  /**
   * Report what only the client knows (Epic 5): a connect
   * that landed, a leave that was on purpose, a browser
   * block, a connect that died. Fire and forget by design:
   * reporting must never break joining, and the endpoint
   * validates everything it logs. A guest sends the join
   * token it already holds; the host sends nothing and the
   * endpoint reads their session instead.
   */
  function reportClientEvent(
    kind: 'joined' | 'left' | 'failure',
    failureType?: string,
    detail?: string,
  ) {
    void fetch(`/api/public/bookings/${bookingId}/join-events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(guestToken ? { t: guestToken } : {}),
        ...(guestKey() ? { g: guestKey() } : {}),
        kind,
        ...(failureType ? { failureType } : {}),
        ...(detail ? { detail } : {}),
      }),
      keepalive: kind === 'left',
    }).catch(() => undefined);
  }

  function reportJoinedOnce() {
    if (joinedReportedRef.current) return;
    joinedReportedRef.current = true;
    reportClientEvent('joined');
  }
  const screenRef = useRef<Screen>('lobby');
  screenRef.current = screen;

  const stopLevelMeter = useCallback(() => {
    if (levelAudioRef.current) {
      cancelAnimationFrame(levelAudioRef.current.raf);
      void levelAudioRef.current.ctx.close().catch(() => undefined);
      levelAudioRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const stopPreview = useCallback(() => {
    previewRunRef.current += 1;
    stopLevelMeter();
    const previewTrack = previewTrackRef.current;
    previewTrackRef.current = null;
    if (previewTrack) {
      void previewTrack.stopProcessor().catch(() => undefined);
      previewTrack.detach();
    }
    previewStreamRef.current?.getTracks().forEach((track) => track.stop());
    previewStreamRef.current = null;
    if (previewVideoRef.current) previewVideoRef.current.srcObject = null;
  }, [stopLevelMeter]);

  const startLevelMeter = useCallback(
    (stream: MediaStream) => {
      stopLevelMeter();
      if (!stream.getAudioTracks().length) return;
      try {
        const ctx = new AudioContext();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const loop = () => {
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (const value of data) peak = Math.max(peak, Math.abs(value - 128) / 128);
          setMicLevel(Math.min(1, peak * 1.6));
          levelAudioRef.current = { ctx, raf: requestAnimationFrame(loop) };
        };
        levelAudioRef.current = { ctx, raf: requestAnimationFrame(loop) };
      } catch {
        // No meter is a cosmetic loss, never a join blocker.
      }
    },
    [stopLevelMeter],
  );

  const refreshDevices = useCallback(async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setMics(devices.filter((d) => d.kind === 'audioinput'));
      setCams(devices.filter((d) => d.kind === 'videoinput'));
      setSpeakers(devices.filter((d) => d.kind === 'audiooutput'));
    } catch {
      // Enumeration failing leaves the pickers empty; joining
      // with the browser default still works.
    }
  }, []);

  /**
   * Out of the meeting at once, from any step of the join and
   * from the room itself. The caller has the words for it.
   */
  const quitRoom = useCallback(() => {
    joinRunRef.current += 1;
    devicesRef.current?.close();
    devicesRef.current = null;
    void roomRef.current?.disconnect().catch(() => undefined);
    roomRef.current = null;
  }, []);

  const acquirePreview = useCallback(async () => {
    stopPreview();
    const run = previewRunRef.current;
    if (!camOn && !micOn) {
      setPreviewState('ready');
      return;
    }
    setPreviewState('starting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: camOn ? (camId ? { deviceId: { exact: camId } } : true) : false,
        audio: micOn ? (micId ? { deviceId: { exact: micId } } : true) : false,
      });
      if (previewRunRef.current !== run) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      previewStreamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack && previewVideoRef.current) {
        // userProvidedTrack: the lobby owns this capture and
        // stops it itself in stopPreview.
        const previewTrack = new LocalVideoTrack(videoTrack, undefined, true);
        previewTrackRef.current = previewTrack;
        previewTrack.attach(previewVideoRef.current);
      }
      startLevelMeter(stream);
      await refreshDevices();
      if (previewRunRef.current === run) setPreviewState('ready');
    } catch (error) {
      if (previewRunRef.current !== run) return;
      const name = (error as { name?: string })?.name ?? '';
      setPreviewState(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'unavailable' : 'denied');
      // The browser blocked the preview, or there is no
      // device to preview with: only the client knows, so
      // the client reports it (Epic 5), once per lobby visit.
      if (!blockedReportedRef.current) {
        blockedReportedRef.current = true;
        reportClientEvent('failure', 'browser_blocked');
      }
    }
  }, [camOn, micOn, camId, micId, refreshDevices, startLevelMeter, stopPreview]);

  // The preview follows the toggles and the pickers: any change
  // re-acquires with the new wishes. It only runs in the lobby.
  useEffect(() => {
    if (screen !== 'lobby') return;
    void acquirePreview();
    return () => stopPreview();
  }, [acquirePreview, screen, previewNonce, stopPreview]);

  // Blur: read the remembered wish and whether this browser can
  // do it, once, after mount.
  useEffect(() => {
    setBlurOn(loadBlurPreference());
    let cancelled = false;
    void blurSupported().then((ok) => {
      if (!cancelled) setBlurAvailable(ok);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Blur on the preview: toggling it never re-acquires the
  // camera, it only swaps the processor on the live preview
  // track. A preview torn down mid-change drops its processor.
  useEffect(() => {
    if (!blurAvailable || previewState !== 'ready') return;
    const track = previewTrackRef.current;
    if (!track) return;
    void applyBlur(track, blurOn)
      .then(() => {
        if (previewTrackRef.current !== track) void track.stopProcessor().catch(() => undefined);
      })
      .catch(() => {
        setBlurOn(false);
        saveBlurPreference(false);
        setJoinError('Background blur could not start on this device. Your camera works without it.');
      });
  }, [blurOn, blurAvailable, previewState]);

  function toggleBlur() {
    const next = !blurOn;
    setBlurOn(next);
    saveBlurPreference(next);
  }

  // Remembered devices (Epic 3, story 3.3.3): the lobby opens
  // with the mic, camera, and speaker the participant picked
  // last time, in this browser, and every later pick in the
  // lobby is written back for the next meeting. The room's own
  // pickers write to the same record.
  const applyRememberedDevices = useCallback(() => {
    const remembered = loadDeviceMemory();
    if (remembered.micId) setMicId(remembered.micId);
    if (remembered.camId) setCamId(remembered.camId);
    if (remembered.speakerId) setSpeakerId(remembered.speakerId);
  }, []);
  useEffect(() => {
    applyRememberedDevices();
  }, [applyRememberedDevices]);

  const skipFirstSaveRef = useRef(true);
  useEffect(() => {
    if (skipFirstSaveRef.current) {
      skipFirstSaveRef.current = false;
      return;
    }
    saveDeviceMemory({ micId, camId, speakerId });
  }, [micId, camId, speakerId]);

  // A clock for the "room opens at" state on the Join button.
  useEffect(() => {
    if (screen !== 'lobby') return;
    const timer = setInterval(() => setClockTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [screen]);

  useEffect(() => {
    return () => {
      stopPreview();
      quitRoom();
    };
  }, [stopPreview, quitRoom]);

  // When the room closes is what the server said as it made this
  // page, and the host may have extended it since. So once that
  // time is up, and after a meeting, the page is read again: the
  // server says when it closes now, or that it has. Until then
  // nobody is refused by the clock of their own computer, which
  // may be ahead, and the page goes on being read. The clock is
  // looked at in here: `timeIsUp` can turn in a render that React
  // throws away, and an effect that waits for it then never runs.
  const timeIsUp = Date.now() > new Date(closesAt).getTime();
  useEffect(() => {
    if (screen !== 'left' && screen !== 'lobby') return;
    const readAgain = () => {
      if (Date.now() > new Date(closesAt).getTime()) router.refresh();
    };
    if (screen === 'left') router.refresh();
    else readAgain();
    const timer = setInterval(readAgain, 3000);
    return () => clearInterval(timer);
  }, [router, screen, closesAt]);

  /**
   * The lobby's one read of the booking (Epic 2's join-info,
   * carrying the Epic 4 admission and removal state). It is
   * how a waiting guest learns the host's decision, and how a
   * disconnected guest learns whether they were removed, the
   * meeting ended, or the connection simply died.
   */
  const fetchJoinInfo = useCallback(async (): Promise<JoinInfo | null> => {
    if (mode !== 'guest' || !guestToken) return null;
    try {
      const key = guestKey();
      const res = await fetch(
        `/api/public/bookings/${bookingId}/join-info?t=${encodeURIComponent(guestToken)}${key ? `&g=${encodeURIComponent(key)}` : ''}`,
      );
      if (!res.ok) return null;
      return (await res.json()) as JoinInfo;
    } catch {
      return null;
    }
  }, [bookingId, guestToken, mode, guestKey]);

  /**
   * The host's way to ask the same on the way out: was the
   * meeting ended somewhere else (their dashboard, another
   * tab), or did the connection die? No answer within a few
   * seconds means the connection. Time being up is not the end
   * for as long as somebody is still in it.
   */
  const fetchHostEnded = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch(`/api/v0/bookings/${bookingId}/waiting`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return false;
      const now = (await res.json()) as { ended?: boolean; phase?: string; goesOn?: boolean };
      return now.ended === true || (now.phase === 'closed' && now.goesOn === false);
    } catch {
      return false;
    }
  }, [bookingId]);

  // A waiting room guest who reloads after being admitted
  // should find the Join button waiting, not a fresh ask. An
  // instant meeting guest (Epic 8) checks on load in either
  // entry mode: removal is per guest there and only join-info
  // can tell this guest the host removed them.
  const checkInfoOnLoad = waitingRoom || (isInstant && mode === 'guest');
  useEffect(() => {
    if (!checkInfoOnLoad || screen !== 'lobby') return;
    let cancelled = false;
    void (async () => {
      const info = await fetchJoinInfo();
      if (cancelled || !info) return;
      if (info.removed) {
        setScreen('removed');
        return;
      }
      if (info.admissionState) setAdmission(info.admissionState);
    })();
    return () => {
      cancelled = true;
    };
  }, [checkInfoOnLoad, screen, fetchJoinInfo]);

  // While the guest waits, poll for the host's decision. The
  // wait always resolves into words: admitted, denied,
  // removed, or the meeting ended before a decision came.
  // Nobody waits on a silent spinner forever.
  useEffect(() => {
    if (!waitingRoom || screen !== 'lobby' || admission !== 'waiting') return;
    const timer = setInterval(() => {
      void (async () => {
        const info = await fetchJoinInfo();
        if (!info) return;
        if (info.removed) {
          setScreen('removed');
          return;
        }
        if (info.phase === 'closed' || info.phase === 'cancelled') {
          setGoneMessage(CLOSED);
          setScreen('gone');
          return;
        }
        if (info.admissionState && info.admissionState !== 'waiting') {
          setAdmission(info.admissionState);
        }
      })();
    }, 2500);
    return () => clearInterval(timer);
  }, [waitingRoom, screen, admission, fetchJoinInfo]);

  async function askToJoin() {
    setAdmissionBusy(true);
    setJoinError(null);
    try {
      const key = guestKey();
      const res = await fetch(
        `/api/public/bookings/${bookingId}/waiting-room?t=${encodeURIComponent(guestToken ?? '')}${key ? `&g=${encodeURIComponent(key)}` : ''}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: name.trim() }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        code?: string;
        error?: string;
      };
      if (!res.ok) {
        if (data.code === 'guest_removed') {
          setScreen('removed');
          return;
        }
        if (data.code === 'room_closed') {
          setGoneMessage(CLOSED);
          setScreen('gone');
          return;
        }
        if (data.code === 'booking_cancelled') {
          setGoneMessage('This meeting was cancelled, so there is no room to join.');
          setScreen('gone');
          return;
        }
        setJoinError(data.error ?? 'Could not ask to join. Try again.');
        return;
      }
      setAdmission('waiting');
    } catch {
      setJoinError('Could not ask to join. Check your connection and try again.');
    } finally {
      setAdmissionBusy(false);
    }
  }

  async function mintToken(): Promise<{ token: string; url: string }> {
    if (mode === 'host') {
      const res = await fetch(`/api/v0/bookings/${bookingId}/room-token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ displayName: name.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        url?: string;
        code?: string;
        error?: string;
      };
      if (!res.ok || !data.token || !data.url) {
        throw Object.assign(new Error(data.error ?? 'Could not get a room token'), {
          code: data.code ?? 'mint_failed',
        });
      }
      return { token: data.token, url: data.url };
    }
    const key = guestKey();
    const res = await fetch(
      `/api/public/bookings/${bookingId}/room-token?t=${encodeURIComponent(guestToken ?? '')}&name=${encodeURIComponent(name.trim())}${key ? `&g=${encodeURIComponent(key)}` : ''}`,
    );
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      url?: string;
      code?: string;
      error?: string;
    };
    if (!res.ok || !data.token || !data.url) {
      throw Object.assign(new Error(data.error ?? 'Could not get a room token'), {
        code: data.code ?? 'mint_failed',
      });
    }
    return { token: data.token, url: data.url };
  }

  async function join(overrides?: { cam: boolean; mic: boolean }) {
    const useCam = overrides?.cam ?? camOn;
    const useMic = overrides?.mic ?? micOn;
    setJoinError(null);
    intentionalLeaveRef.current = false;
    setScreen('connecting');
    // Which step is running when a throw lands in the catch
    // decides what the throw means: before connect resolves
    // it is the media server, after it, it is not (the Nov
    // 20, 2026 fix, see lib/join-devices).
    let phase: JoinPhase = 'mint';
    const run = ++joinRunRef.current;
    // Asked after every wait: the person may have left, or the
    // host may have ended it, and whoever did that has already
    // put this right on the screen and closed the room.
    const over = () => joinRunRef.current !== run;
    try {
      const minted = await mintToken();
      if (over()) return;
      stopPreview();
      const room = new Room({
        videoCaptureDefaults: camId ? { deviceId: camId } : undefined,
        audioCaptureDefaults: micId ? { deviceId: micId } : undefined,
        adaptiveStream: true,
        dynacast: true,
      });
      roomRef.current = room;
      const devices = new MeetingDevices<LocalTrack, BlurProcessor>(room.localParticipant);
      devicesRef.current = devices;
      // The room component owns every in room event. The one
      // event owned here is the final disconnect: LiveKit
      // reconnects on its own through transient drops, so a
      // Disconnected that reaches this handler means it gave
      // up, OR the server ended this participant's time in
      // the room (Epic 4: the host removed them, or ended the
      // meeting for everyone). A guest asks join-info which
      // of those it was before landing anywhere, so a removed
      // guest sees the removal message and not a fake
      // connection failure. The host asks too, because the
      // meeting can be ended from the dashboard. A disconnect
      // we asked for (Leave) is none of these. Neither is a
      // connect that fails: it disconnects just before it
      // throws, and the catch below has the words for it.
      room.on(RoomEvent.Disconnected, (reason) => {
        if (phase === 'connect') return;
        if (roomRef.current !== room) return;
        quitRoom();
        if (intentionalLeaveRef.current) return;
        if (screenRef.current !== 'inroom' && screenRef.current !== 'connecting') return;
        if (mode === 'host' && reason === DisconnectReason.DUPLICATE_IDENTITY) {
          setGoneMessage('This meeting is open in another tab.');
          setScreen('gone');
          return;
        }
        // The answer can take its time. Whoever has pressed Leave
        // or End by then, or is back in the meeting, has the right
        // words on the screen already.
        const out = joinRunRef.current;
        const late = () => joinRunRef.current !== out;
        if (mode === 'guest') {
          void (async () => {
            const info = await fetchJoinInfo();
            if (late()) return;
            if (info?.removed) {
              setScreen('removed');
              return;
            }
            if (info?.ended) {
              setGoneMessage('The host ended this meeting. The room has closed.');
              setScreen('gone');
              return;
            }
            joinedReportedRef.current = false;
            reportClientEvent('failure', 'livekit_unreachable');
            setFailedMessage(
              'The connection to the meeting dropped and could not be restored.',
            );
            setScreen('failed');
          })();
          return;
        }
        void (async () => {
          const hasEnded = await fetchHostEnded();
          if (late()) return;
          if (hasEnded) {
            setGoneMessage('This meeting has ended, and the room is closed for everyone.');
            setScreen('gone');
            return;
          }
          joinedReportedRef.current = false;
          reportClientEvent('failure', 'livekit_unreachable');
          setFailedMessage(
            'The connection to the meeting dropped and could not be restored. The meeting goes on for everyone else until you end it.',
          );
          setGoesOn(true);
          setScreen('failed');
        })();
      });
      phase = 'connect';
      await room.connect(minted.url, minted.token);
      phase = 'setup';
      setGoesOn(false);
      if (speakerId) {
        try {
          await room.switchActiveDevice('audiooutput', speakerId);
        } catch {
          // Speaker switching is not supported everywhere (Firefox);
          // the system default keeps working.
        }
      }
      if (over()) return;
      // Connected: the join has happened, and nothing from
      // here on may tear it down (the Nov 20, 2026 lesson: a
      // guest whose mic would not turn on was disconnected
      // four times and told the infrastructure was down).
      // Each device is enabled on its own through the helper
      // in lib/join-devices, which never throws: a failure is
      // reported under its own failure type and named in the
      // notice the room opens with, and the person joins
      // with that device off.
      const deviceFailures: DeviceFailure[] = [];
      if (useMic) {
        const failure = await enableJoinDevice(devices, 'mic');
        if (over()) return;
        if (failure) {
          deviceFailures.push(failure);
          reportClientEvent('failure', 'device_enable_failed', deviceFailureDetail(failure));
        }
      }
      let blurFailed = false;
      if (useCam && blurOn && blurAvailable) {
        // Blur from the very first published frame: the camera
        // is created WITH the processor, never blurred after the
        // fact. Someone who asked for blur gets their camera off,
        // not an unblurred room, if the processor cannot start.
        try {
          const processor = await createBlurProcessor();
          await devices.turnOn('camera', processor);
        } catch {
          if (over()) return;
          saveBlurPreference(false);
          blurFailed = true;
        }
      } else if (useCam) {
        const failure = await enableJoinDevice(devices, 'camera');
        if (failure) {
          deviceFailures.push(failure);
          reportClientEvent('failure', 'device_enable_failed', deviceFailureDetail(failure));
        }
      }
      if (over()) return;
      const notices: string[] = [];
      const deviceNotice = deviceFailureNotice(deviceFailures);
      if (deviceNotice) notices.push(deviceNotice);
      if (blurFailed) {
        notices.push(
          'Background blur could not start, so your camera is off. Turn it on when you are ready to be seen without blur.',
        );
      }
      setJoinNotice(notices.length ? notices.join(' ') : null);
      setRoomNonce((n) => n + 1);
      setScreen('inroom');
      reportJoinedOnce();
    } catch (error) {
      if (over()) return;
      const code = (error as { code?: string })?.code ?? '';
      if (!code && failureTypeForUncodedThrow(phase) === 'post_connect_failed') {
        // Connected, then something in the setup threw that
        // the per-device guards did not own. The room stays
        // up: the person is in the meeting, told in plain
        // words, and the failure is logged as itself, never
        // as the media server being unreachable.
        reportClientEvent('failure', 'post_connect_failed', errorNameOf(error));
        setJoinNotice(
          'You are in the meeting, but something went wrong while finishing setup. If your camera or mic looks off, use the buttons below to turn them on.',
        );
        setRoomNonce((n) => n + 1);
        setScreen('inroom');
        reportJoinedOnce();
        return;
      }
      quitRoom();
      if (code === 'room_full') {
        // Epic 5, story 5.1.3: every seat is taken. Its own
        // screen, because the next step (wait for a seat, or
        // ask the host for another time) is not the next step
        // for an ended meeting or a dead server.
        setFull(true);
        setGoneMessage(
          `This meeting is full. Every seat is taken right now. If someone leaves, a seat opens up, so you can check again in a bit. Or ${
            isInstant ? 'ask' : 'reply to your calendar invite and ask'
          } the host about another time.`,
        );
        setScreen('gone');
      } else if (code === 'room_closed') {
        setGoneMessage(CLOSED);
        setScreen('gone');
      } else if (code === 'booking_cancelled') {
        setGoneMessage('This meeting was cancelled, so there is no room to join.');
        setScreen('gone');
      } else if (code === 'bad_token') {
        setGoneMessage('That join link is not valid. Use the exact link from your invite.');
        setScreen('gone');
      } else if (code === 'guest_removed') {
        setScreen('removed');
      } else if (code === 'admission_required') {
        // The host has not admitted this guest (the mint
        // refuses a publishing token before admission, Epic
        // 4). Back to the waiting state in plain words; the
        // lobby poll picks up any later decision.
        setAdmission('waiting');
        setJoinError('The host has not let you in yet. You are back in the waiting room.');
        setScreen('lobby');
        setPreviewNonce((n) => n + 1);
      } else if (code === 'room_not_open') {
        setJoinError(`The room has not opened yet. It opens at ${opensLabel}.`);
        setScreen('lobby');
        setPreviewNonce((n) => n + 1);
      } else if (code === 'livekit_not_configured') {
        setJoinError('Video is not set up for this meeting yet. Let the host know.');
        setScreen('lobby');
        setPreviewNonce((n) => n + 1);
      } else if (code === 'livekit_unreachable') {
        setFailedMessage(
          'Meeting infrastructure is unreachable right now. Check your connection, then try again.',
        );
        setScreen('failed');
      } else {
        // The mint answered but the connect itself failed:
        // the meeting infrastructure could not be reached.
        // Post-connect throws never reach this branch (the
        // guard at the top of the catch keeps the room and
        // reports post_connect_failed), so unreachable here
        // means the connect, and only the connect. Plain
        // words and a retry, the redChat voice style (story
        // 3.5.4). The client reports it too (Epic 5), so an
        // unreachable media server is visible in the logs as
        // itself, not as a pile of mint successes.
        reportClientEvent('failure', 'livekit_unreachable');
        setFailedMessage(
          'Meeting infrastructure is unreachable right now. Check your connection, then try again.',
        );
        setScreen('failed');
      }
    }
  }

  function ended() {
    intentionalLeaveRef.current = true;
    quitRoom();
    setGoneMessage('You ended this meeting, and the room is closed for everyone.');
    setScreen('gone');
  }

  /** From outside the room, when there is no way back in to end it there. */
  async function endFromHere() {
    if (!window.confirm('End the meeting for everyone? Everyone is disconnected and the room closes.')) return;
    setEnding(true);
    const why = await endMeeting(bookingId);
    setEnding(false);
    if (!why) return ended();
    setFailedMessage(`${NOT_ENDED}. ${why} Until it ends, everyone in it can go on talking.`);
  }

  function leave() {
    intentionalLeaveRef.current = true;
    reportClientEvent('left');
    joinedReportedRef.current = false;
    quitRoom();
    setScreen('left');
  }

  const notYetOpen = Date.now() < new Date(opensAt).getTime();

  const deviceLabel = (d: MediaDeviceInfo, kind: string, i: number) =>
    d.label || `${kind} ${i + 1}`;

  if (screen === 'gone') {
    return (
      <div
        className="rounded-2xl border border-border bg-bg-secondary p-8"
        data-testid={full ? 'join-full' : 'join-gone'}
      >
        <h1 className="text-2xl font-semibold">{props.meetingName}</h1>
        <p className="mt-2 text-sm text-text-secondary">{goneMessage}</p>
        {full && (
          <button
            type="button"
            data-testid="full-check-again"
            onClick={() => {
              setFull(false);
              applyRememberedDevices();
              setScreen('lobby');
              setPreviewNonce((n) => n + 1);
            }}
            className="mt-6 rounded-lg bg-[var(--primary-color)] px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
          >
            Check again
          </button>
        )}
      </div>
    );
  }

  if (screen === 'removed') {
    return (
      <div className="rounded-2xl border border-border bg-bg-secondary p-8" data-testid="join-removed">
        <h1 className="text-2xl font-semibold">You were removed from the meeting</h1>
        <p className="mt-2 text-sm text-text-secondary">
          The host removed you from {props.meetingName}, so this link no longer works.
          If that is a surprise,{' '}
          {isInstant ? 'ask the host.' : 'reply to your calendar invite and ask the host.'}
        </p>
      </div>
    );
  }

  if (screen === 'left') {
    return (
      <div className="rounded-2xl border border-border bg-bg-secondary p-8" data-testid="join-left">
        <h1 className="text-2xl font-semibold">You left the meeting</h1>
        <p className="mt-2 text-sm text-text-secondary">
          {mode === 'host' && timeIsUp
            ? 'The time for this meeting is up, but you can come back in for as long as somebody is in it.'
            : `Your link still works. You can come back in any time until the room closes at ${closesLabel}.`}
        </p>
        <button
          type="button"
          data-testid="rejoin-button"
          onClick={() => {
            // The room may have saved new device picks while
            // this component stayed mounted; the lobby must
            // open with them, not with its own older state.
            applyRememberedDevices();
            setScreen('lobby');
            setPreviewNonce((n) => n + 1);
          }}
          className="mt-6 rounded-lg bg-[var(--primary-color)] px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
        >
          Back to the lobby
        </button>
      </div>
    );
  }

  if (screen === 'failed') {
    return (
      <div className="rounded-2xl border border-border bg-bg-secondary p-8" data-testid="join-failed">
        <h1 className="text-2xl font-semibold">{props.meetingName}</h1>
        <p className="mt-2 text-sm text-text-secondary" role="status">{failedMessage}</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="retry-button"
            disabled={ending}
            onClick={() => void join()}
            className="rounded-lg bg-[var(--primary-color)] px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90 disabled:opacity-50"
          >
            Try again
          </button>
          <button
            type="button"
            disabled={ending}
            onClick={() => {
              applyRememberedDevices();
              setScreen('lobby');
              setPreviewNonce((n) => n + 1);
            }}
            className="rounded-lg border border-border px-5 py-2.5 text-sm text-text-secondary transition hover:text-text-primary disabled:opacity-50"
          >
            Back to the lobby
          </button>
          {goesOn && (
            <button
              type="button"
              data-testid="failed-end-button"
              disabled={ending}
              onClick={() => void endFromHere()}
              className="rounded-lg border border-border px-5 py-2.5 text-sm text-text-secondary transition hover:text-text-primary disabled:opacity-50"
            >
              {ending ? 'Ending...' : 'End meeting for everyone'}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (screen === 'connecting') {
    return (
      <div className="rounded-2xl border border-border bg-bg-secondary p-8" data-testid="room-connecting">
        <h1 className="text-2xl font-semibold">{props.meetingName}</h1>
        <p className="mt-2 text-sm text-text-secondary" role="status">
          Connecting to the meeting...
        </p>
      </div>
    );
  }

  if (screen === 'inroom' && roomRef.current && devicesRef.current) {
    return (
      <MeetingRoom
        key={roomNonce}
        room={roomRef.current}
        devices={devicesRef.current}
        bookingId={bookingId}
        isHost={mode === 'host'}
        loadJoinInfo={fetchJoinInfo}
        inviteUrl={mode === 'host' ? (props.inviteUrl ?? null) : null}
        meetingName={props.meetingName}
        hostName={props.hostName}
        initialDevices={{ micId, camId, speakerId }}
        initialNotice={joinNotice}
        onLeave={leave}
        onEnded={ended}
      />
    );
  }

  // Lobby (story 2.2), mobile first: the preview leads with
  // its controls on it (the way every call app does it), and
  // the details, name, and join sit beside it on desktop or
  // under it on a phone. Device pickers fold away; most people
  // never need them.
  const previewLive = camOn && (previewState === 'ready' || previewState === 'starting');
  const joinDisabledLabel = notYetOpen ? `Room opens at ${opensLabel}` : null;
  const primaryButton =
    'w-full rounded-full bg-[var(--primary-color)] px-6 py-3 text-sm font-semibold text-white transition hover:opacity-90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50';
  const previewButton = (on: boolean) =>
    `flex h-11 w-11 items-center justify-center rounded-full backdrop-blur-md transition active:scale-95 ${
      on ? 'bg-white/20 text-white hover:bg-white/30' : 'bg-red-600 text-white hover:bg-red-500'
    }`;

  return (
    <div
      className="rounded-3xl border border-border bg-bg-secondary p-3 sm:p-6 md:p-7"
      data-testid="join-lobby"
    >
      <div className="grid gap-5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] md:gap-7">
        <div>
          <div className="relative aspect-[4/3] w-full overflow-hidden rounded-2xl bg-zinc-900 sm:aspect-video">
            <video
              ref={previewVideoRef}
              autoPlay
              playsInline
              muted
              data-testid="preview-video"
              className={`h-full w-full -scale-x-100 object-cover ${camOn ? '' : 'hidden'}`}
            />
            {!camOn && (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-sm text-white/60">
                <span
                  className="flex h-20 w-20 items-center justify-center rounded-full text-2xl font-semibold text-white"
                  style={{ backgroundColor: colorForIdentity(name || 'guest') }}
                >
                  {initialsFor(name)}
                </span>
                Camera is off
              </div>
            )}
            {previewLive && previewState === 'starting' && (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-white/60">
                Starting your camera...
              </div>
            )}

            {micOn && previewState === 'ready' && (
              <div
                className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1.5 backdrop-blur-md"
                aria-hidden
              >
                <Mic className="h-3.5 w-3.5 text-white/80" />
                <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/20">
                  <div
                    className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                    style={{ width: `${Math.round(micLevel * 100)}%` }}
                    data-testid="mic-level"
                  />
                </div>
              </div>
            )}

            <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-3 bg-gradient-to-t from-black/60 to-transparent pb-3 pt-10">
              <button
                type="button"
                data-testid="mic-toggle"
                aria-pressed={micOn}
                aria-label={micOn ? 'Turn microphone off' : 'Turn microphone on'}
                title={micOn ? 'Microphone on' : 'Microphone off'}
                onClick={() => setMicOn((v) => !v)}
                className={previewButton(micOn)}
              >
                {micOn ? <Mic className="h-5 w-5" aria-hidden /> : <MicOff className="h-5 w-5" aria-hidden />}
              </button>
              <button
                type="button"
                data-testid="camera-toggle"
                aria-pressed={camOn}
                aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
                title={camOn ? 'Camera on' : 'Camera off'}
                onClick={() => setCamOn((v) => !v)}
                className={previewButton(camOn)}
              >
                {camOn ? <Video className="h-5 w-5" aria-hidden /> : <VideoOff className="h-5 w-5" aria-hidden />}
              </button>
              {blurAvailable && (
                <button
                  type="button"
                  data-testid="lobby-blur-toggle"
                  aria-pressed={blurOn}
                  aria-label={blurOn ? 'Turn background blur off' : 'Blur your background'}
                  title={blurOn ? 'Background blur on' : 'Blur your background'}
                  onClick={toggleBlur}
                  disabled={!camOn}
                  className={`flex h-11 items-center gap-2 rounded-full px-4 text-sm font-medium backdrop-blur-md transition active:scale-95 disabled:opacity-40 ${
                    blurOn
                      ? 'bg-[var(--primary-color)] text-white hover:opacity-90'
                      : 'bg-white/20 text-white hover:bg-white/30'
                  }`}
                >
                  <Sparkles className="h-4 w-4" aria-hidden />
                  <span>{blurOn ? 'Blur on' : 'Blur'}</span>
                </button>
              )}
            </div>
          </div>

          {(previewState === 'denied' || previewState === 'unavailable') && (
            <div
              className="mt-3 rounded-2xl border border-amber-400/40 p-4"
              data-testid="permission-denied"
            >
              <p className="text-sm font-medium">
                {previewState === 'denied'
                  ? 'Your browser blocked the camera or microphone'
                  : 'No camera or microphone was found'}
              </p>
              <p className="mt-1 text-sm text-text-secondary">
                {previewState === 'denied'
                  ? 'This meeting needs your permission to use them. Check the camera icon in your browser address bar, allow access, then try again. You can also join without video, or just listen.'
                  : 'This device does not seem to have a camera or microphone available. You can still join and listen.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewNonce((n) => n + 1)}
                  className="rounded-full border border-border px-4 py-2 text-sm text-text-secondary transition hover:text-text-primary"
                >
                  Try again
                </button>
                {previewState === 'denied' && (
                  <button
                    type="button"
                    data-testid="audio-only-button"
                    onClick={() => setCamOn(false)}
                    className="rounded-full border border-border px-4 py-2 text-sm text-text-secondary transition hover:text-text-primary"
                  >
                    Join with microphone only
                  </button>
                )}
                <button
                  type="button"
                  data-testid="listen-only-button"
                  onClick={() => {
                    setCamOn(false);
                    setMicOn(false);
                    void join({ cam: false, mic: false });
                  }}
                  className="rounded-full border border-border px-4 py-2 text-sm text-text-secondary transition hover:text-text-primary"
                >
                  Listen only
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col px-1 sm:px-0">
          <h1 className="text-xl font-semibold sm:text-2xl">{props.meetingName}</h1>
          <p className="mt-1 text-sm text-text-secondary">
            with {props.hostName} · {props.dateLabel}, {props.timeLabel}
          </p>
          {props.willRecord && (
            <p
              className="mt-3 flex items-start gap-2 rounded-xl bg-red-600/10 px-3 py-2 text-sm text-text-secondary"
              data-testid="will-record-note"
            >
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500" aria-hidden />
              This meeting will be recorded. The recording starts automatically when the
              meeting begins.
            </p>
          )}

          {mode === 'host' && props.inviteUrl && (
            <div
              className="mt-4 rounded-2xl border border-border p-3"
              data-testid="invite-link-box"
            >
              <p className="text-sm font-medium">Invite link</p>
              <p className="mt-0.5 text-xs text-text-secondary">
                Send this link to anyone you want in the meeting. Everyone who opens it gets
                their own seat.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code
                  className="min-w-0 flex-1 truncate rounded-lg bg-bg px-3 py-2 text-xs"
                  data-testid="invite-link"
                >
                  {props.inviteUrl}
                </code>
                <button
                  type="button"
                  data-testid="copy-invite-button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(props.inviteUrl ?? '')
                      .then(() => {
                        setInviteCopied(true);
                        setTimeout(() => setInviteCopied(false), 2000);
                      })
                      .catch(() => undefined);
                  }}
                  className="shrink-0 rounded-full bg-[var(--primary-color)] px-4 py-2 text-xs font-semibold text-white transition hover:opacity-90"
                >
                  {inviteCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          <label className="mt-5 block text-sm font-medium" htmlFor="join-name">
            Your name
          </label>
          <input
            id="join-name"
            data-testid="name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            autoComplete="name"
            className="mt-1.5 w-full rounded-xl border border-border bg-bg px-3.5 py-2.5 text-base text-text-primary sm:text-sm"
          />

          {joinError && (
            <p
              className="mt-3 rounded-xl border border-accent/40 px-3 py-2 text-sm text-text-secondary"
              data-testid="join-error"
            >
              {joinError}
            </p>
          )}

          <div className="mt-5">
            {waitingRoom && admission === 'waiting' ? (
              <div
                className="rounded-2xl border border-border p-4"
                data-testid="waiting-panel"
                role="status"
              >
                <p className="flex items-center gap-2 text-sm font-medium">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" aria-hidden />
                  You are in the waiting room
                </p>
                <p className="mt-1 text-sm text-text-secondary">
                  {props.hostName} will let you in soon. Stay on this page, and you will be able
                  to join the moment they do.
                </p>
              </div>
            ) : waitingRoom && admission === 'denied' ? (
              <div
                className="rounded-2xl border border-border p-4"
                data-testid="admission-denied"
              >
                <p className="text-sm font-medium">The host could not admit you</p>
                <p className="mt-1 text-sm text-text-secondary">
                  That ends this try. If you think it was a mistake, ask again and the host will
                  see a new request.
                </p>
                <button
                  type="button"
                  data-testid="ask-again-button"
                  disabled={notYetOpen || !name.trim() || admissionBusy}
                  onClick={() => void askToJoin()}
                  className={`mt-3 ${primaryButton}`}
                >
                  Ask again
                </button>
              </div>
            ) : waitingRoom && admission !== 'admitted' ? (
              <>
                <button
                  type="button"
                  data-testid="ask-to-join-button"
                  disabled={notYetOpen || !name.trim() || admissionBusy}
                  onClick={() => void askToJoin()}
                  className={primaryButton}
                >
                  {joinDisabledLabel ?? 'Ask to join'}
                </button>
                {!notYetOpen && (
                  <p className="mt-2 text-center text-xs text-text-secondary">
                    This meeting uses a waiting room. Ask to join, and {props.hostName} will let
                    you in.
                  </p>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="join-button"
                  disabled={notYetOpen || !name.trim()}
                  onClick={() => void join()}
                  className={primaryButton}
                >
                  {joinDisabledLabel ?? 'Join meeting'}
                </button>
                {!notYetOpen && !timeIsUp && (
                  <p className="mt-2 text-center text-xs text-text-secondary">
                    {waitingRoom
                      ? `The host let you in. The room closes at ${closesLabel}.`
                      : `The room is open. It closes at ${closesLabel}.`}
                  </p>
                )}
              </>
            )}
          </div>

          <details className="group mt-5 rounded-2xl border border-border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
              Microphone, camera, and speaker
              <ChevronDown
                className="h-4 w-4 text-text-secondary transition group-open:rotate-180"
                aria-hidden
              />
            </summary>
            <div className="grid gap-3 px-4 pb-4">
              <label className="block text-sm">
                <span className="text-text-secondary">Microphone</span>
                <select
                  data-testid="device-mic"
                  value={micId}
                  onChange={(e) => setMicId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-sm text-text-primary"
                >
                  <option value="">Browser default</option>
                  {mics.map((d, i) => (
                    <option key={d.deviceId || `mic-${i}`} value={d.deviceId}>
                      {deviceLabel(d, 'Microphone', i)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-text-secondary">Camera</span>
                <select
                  data-testid="device-camera"
                  value={camId}
                  onChange={(e) => setCamId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-sm text-text-primary"
                >
                  <option value="">Browser default</option>
                  {cams.map((d, i) => (
                    <option key={d.deviceId || `cam-${i}`} value={d.deviceId}>
                      {deviceLabel(d, 'Camera', i)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm">
                <span className="text-text-secondary">Speaker</span>
                <select
                  data-testid="device-speaker"
                  value={speakerId}
                  onChange={(e) => setSpeakerId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-sm text-text-primary"
                >
                  <option value="">Browser default</option>
                  {speakers.map((d, i) => (
                    <option key={d.deviceId || `spk-${i}`} value={d.deviceId}>
                      {deviceLabel(d, 'Speaker', i)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
