import { NextResponse } from 'next/server';

import { brandingUpdateSchema, MAX_LOGO_BYTES } from '@redmeet/core';
import { gate, badRequest, notFound } from '@/lib/api-gate';
import { cleanLogo } from '@/lib/brand-logo';
import { hasPremium, savedBranding } from '@/lib/branding';
import { getDb } from '@/lib/db';
import { MeetHost, type MeetHostDoc } from '@/models/meet-host';

export const dynamic = 'force-dynamic';

function settings(host: MeetHostDoc) {
  return NextResponse.json({
    premium: true, slug: host.slug, branding: savedBranding(host), logo: host.brandLogo ?? null,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

const unavailable = () => NextResponse.json({ error: 'Could not check Premium access. Try again.' }, { status: 503 });

export async function GET(request: Request) {
  const auth = await gate(request);
  if (!auth.ok) return auth.response;
  const ownerId = auth.user.userId;
  const premium = await hasPremium(ownerId).catch(() => null);
  if (premium == null) return unavailable();
  if (!premium) return NextResponse.json({ premium: false }, { headers: { 'Cache-Control': 'private, no-store' } });
  await getDb();
  const host = await MeetHost.findOne({ ownerId }).select('+brandLogo');
  return host ? settings(host) : notFound();
}

// Bound the stream, including chunked uploads, before parsing base64 in JSON.
async function readUpdate(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 8192) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function PUT(request: Request) {
  const auth = await gate(request, { mutate: true });
  if (!auth.ok) return auth.response;
  const ownerId = auth.user.userId;
  const premium = await hasPremium(ownerId).catch(() => null);
  if (premium == null) return unavailable();
  if (!premium) return NextResponse.json({ error: 'Premium is required to publish branding.' }, { status: 403 });

  const parsed = brandingUpdateSchema.safeParse(await readUpdate(request).catch(() => null));
  if (!parsed.success) return badRequest('Check the name, colours, website addresses and logo (up to 2 MB).');
  const { branding, logo } = parsed.data;
  const fields: Partial<MeetHostDoc> = { branding };
  if (logo !== undefined) {
    try {
      fields.brandLogo = logo ? await cleanLogo(logo) : null;
      fields.brandLogoUpdatedAt = logo ? new Date() : null;
    } catch {
      return badRequest('Choose a still JPEG, PNG or WebP image up to 2 MB and 16 megapixels.');
    }
  }
  await getDb();
  const host = await MeetHost.findOneAndUpdate({ ownerId }, { $set: fields }, {
    returnDocument: 'after', runValidators: true,
  }).select('+brandLogo');
  return host ? settings(host) : notFound();
}
