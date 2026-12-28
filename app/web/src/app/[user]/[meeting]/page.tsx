import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import BookingFlow from '@/components/booking/BookingFlow';
import { BookingShell } from '@/components/booking/BookingShell';
import { guestBrand } from '@/lib/branding';
import { guestMetadata } from '@/lib/guest-metadata';
import { flowMeeting, getHostBySlug } from '@/lib/hosts';
import { MeetType } from '@/models/meet-type';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ user: string; meeting: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { user, meeting } = await params;
  const host = await getHostBySlug(user);
  return host ? guestMetadata(await guestBrand(host), `Meet with ${host.displayName}, ${meeting}`) : {};
}

export default async function SchedulerPage({ params }: Props) {
  const { user, meeting } = await params;
  const host = await getHostBySlug(user);
  if (!host) notFound();
  const type = await MeetType.findOne({ hostId: host._id, slug: meeting, deletedAt: null });
  if (!type) notFound();
  // Switched off, not gone: the host's page shows what is open.
  if (!type.active) redirect(`/${host.slug}`);
  return (
    <BookingShell color={host.color} brand={await guestBrand(host)} zone={host.timeZone}>
      <BookingFlow slug={host.slug} hostName={host.displayName} meeting={flowMeeting(type)} />
    </BookingShell>
  );
}
