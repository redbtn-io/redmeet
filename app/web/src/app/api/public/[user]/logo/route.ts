import { guestBrand } from '@/lib/branding';
import { getDb } from '@/lib/db';
import { MeetHost } from '@/models/meet-host';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ user: string }> }) {
  const { user } = await params;
  await getDb();
  const host = await MeetHost.findOne({ slug: user }).select('ownerId slug branding brandLogoUpdatedAt brandLogo');
  const brand = host && await guestBrand(host);
  const image = host?.brandLogo?.match(/^data:image\/(webp|jpeg);base64,([a-zA-Z0-9+/]+=*)$/);
  if (!brand?.logo || !image) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(Buffer.from(image[2]!, 'base64')), {
    headers: {
      'Content-Type': 'image/' + image[1],
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
