import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BookingShell } from '@/components/booking/BookingShell';
import { MeetingList } from '@/components/booking/MeetingList';
import { guestBrand } from '@/lib/branding';
import { guestMetadata } from '@/lib/guest-metadata';
import { getHostBySlug, listMeetingTypes, flowMeeting } from '@/lib/hosts';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ user: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const host = await getHostBySlug((await params).user);
  return host ? guestMetadata(await guestBrand(host), 'Meet with ' + host.displayName) : {};
}

export default async function BookingPage({ params }: Props) {
  const host = await getHostBySlug((await params).user);
  if (!host) notFound();
  const [brand, types] = await Promise.all([guestBrand(host), listMeetingTypes(host._id, true)]);
  return (
    <BookingShell color={host.color} brand={brand} zone={host.timeZone}>
      <MeetingList slug={host.slug} hostName={host.displayName} bio={host.bio} meetings={types.map(flowMeeting)} />
      {!brand && (
        <p className="mt-2 text-center text-sm text-text-secondary">
          Powered by{' '}
          <a href="https://redbtn.io" target="_blank" rel="noreferrer"
            className="font-medium underline-offset-4 hover:underline" style={{ color: 'var(--primary-color)' }}>
            redbtn
          </a>
        </p>
      )}
    </BookingShell>
  );
}
