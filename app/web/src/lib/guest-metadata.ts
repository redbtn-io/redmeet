import 'server-only';
import type { Metadata } from 'next';
import type { PublicBrand } from '@redmeet/core';
import { getDb } from '@/lib/db';
import { guestBrand } from '@/lib/branding';
import { MeetBooking } from '@/models/meet-booking';
import { MeetHost } from '@/models/meet-host';

export function guestMetadata(brand: PublicBrand | null, subject: string): Metadata {
  if (!brand) return { title: subject + ', redMeet' };
  const title = subject + ' · ' + brand.name;
  const images = brand.logo ? [brand.logo] : [];
  return {
    title: { absolute: title },
    description: title,
    applicationName: brand.name,
    manifest: null,
    appleWebApp: { title: brand.name },
    icons: { icon: images, apple: images },
    openGraph: { title, description: title, siteName: brand.name, images },
    twitter: { title, description: title, card: 'summary', images },
  };
}

/** Private booking and room titles must contain no attendee or invite details. */
export async function appointmentMetadata(id: string, subject: string): Promise<Metadata> {
  if (!/^[a-f\d]{24}$/i.test(id)) return {};
  await getDb();
  const booking = await MeetBooking.findById(id).select('hostId');
  const host = booking && await MeetHost.findById(booking.hostId).select('slug ownerId branding brandLogoUpdatedAt');
  return {
    ...guestMetadata(host ? await guestBrand(host) : null, subject),
    robots: { index: false, follow: false },
  };
}
