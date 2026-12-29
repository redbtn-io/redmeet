import { cache } from 'react';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { BookingEmbed } from '@/components/booking/BookingEmbed';
import { BookingShell } from '@/components/booking/BookingShell';
import { guestBrand } from '@/lib/branding';
import { guestMetadata } from '@/lib/guest-metadata';
import { getHostBySlug, listMeetingTypes, flowMeeting } from '@/lib/hosts';
import { EMBED_HEADER } from '@/proxy';

export const dynamic = 'force-dynamic';
type Props = { params: Promise<{ user: string }> };

// The proxy binds the browser to one HTTPS ancestor. That exact same
// origin MUST also be saved by this host before any scheduler renders.
const embeddedHost = cache(async (slug: string) => {
  const site = (await headers()).get(EMBED_HEADER);
  if (!site) notFound();
  const host = await getHostBySlug(slug);
  if (!host) notFound();
  const brand = await guestBrand(host, site);
  if (!brand) notFound();
  return { host, brand };
});

export async function generateMetadata({ params }: Props) {
  const { host, brand } = await embeddedHost((await params).user);
  return { ...guestMetadata(brand, 'Meet with ' + host.displayName), robots: { index: false } };
}

export default async function EmbedPage({ params }: Props) {
  const { host, brand } = await embeddedHost((await params).user);
  const meetings = (await listMeetingTypes(host._id, true)).map(flowMeeting);
  return (
    <BookingShell brand={brand} color={host.color} zone={host.timeZone} embedded>
      <BookingEmbed slug={host.slug} hostName={host.displayName} bio={host.bio} meetings={meetings}
        servedOn={new Date().toISOString().slice(0, 10)} />
    </BookingShell>
  );
}
