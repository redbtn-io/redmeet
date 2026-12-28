import Link from 'next/link';
import type { FlowMeeting } from './BookingFlow';

export function MeetingList({ slug, hostName, bio, meetings, choose }: {
  slug: string;
  hostName: string;
  bio: string;
  meetings: FlowMeeting[];
  choose?: (meeting: FlowMeeting) => void;
}) {
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-10">
      <div className="flex flex-col items-center text-center">
        <div className="host-initial flex h-16 w-16 items-center justify-center rounded-full text-2xl font-semibold text-white"
          style={{ backgroundColor: 'var(--primary-color)' }}>
          {hostName.charAt(0).toUpperCase()}
        </div>
        <h1 className="mt-4 text-2xl font-semibold">Meet with {hostName}</h1>
        <p className="mt-2 max-w-md text-sm text-text-secondary">
          {bio || 'Pick a meeting type and a time that works for you.'}
        </p>
      </div>
      {meetings.length === 0 ? (
        <p className="mt-10 text-center text-sm text-text-secondary">No meeting types are open right now. Check back soon.</p>
      ) : (
        <div className={`mt-8 grid grid-cols-1 gap-3 ${meetings.length === 1 ? 'mx-auto max-w-md' : 'sm:grid-cols-2'}`}>
          {meetings.map((meeting) => {
            const card = (
              <>
                <span className="flex items-start justify-between gap-3 font-semibold">
                  {meeting.name}<span aria-hidden className="text-lg transition group-hover:translate-x-1">→</span>
                </span>
                {meeting.description && <span className="mt-1.5 line-clamp-2 text-sm text-text-secondary">{meeting.description}</span>}
                <span className="mt-3 block text-xs uppercase tracking-wider text-text-secondary">{meeting.length} minutes</span>
              </>
            );
            const classes = 'meeting-item group cursor-pointer rounded-2xl border border-border bg-bg-secondary p-5 text-left transition hover:border-[var(--primary-color)]';
            return choose
              ? <button key={meeting.link} onClick={() => choose(meeting)} className={classes}>{card}</button>
              : <Link key={meeting.link} href={`/${slug}/${meeting.link}`} className={classes}>{card}</Link>;
          })}
        </div>
      )}
    </main>
  );
}
