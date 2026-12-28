import 'server-only';
import { cache } from 'react';

import { activeEntitlements, getUserModel, type Entitlement } from '@redbtn/redauth';
import { brandingSchema, type Branding, type PublicBrand } from '@redmeet/core';

import { getAuth } from '@/lib/session';
import type { MeetHostDoc } from '@/models/meet-host';

export function includesPremium(entitlements?: Entitlement[]) {
  // Personal subscriptions and individually granted Premium access use the
  // same read-time scope, start, status and expiry checks.
  return activeEntitlements(entitlements).some((grant) =>
    grant.product === 'redsuite' ||
    (grant.product === 'redmeet' && grant.key === 'redmeet.premium'));
}

// React's cache is request-scoped. Never share an access decision across requests.
export const hasPremium = cache(async (ownerId: string): Promise<boolean> => {
  const users = getUserModel(await getAuth().getConnection());
  const user = await users.findById(ownerId).select('entitlements').lean();
  return includesPremium(user?.entitlements);
});

type Host = Pick<MeetHostDoc, 'branding' | 'brandLogoUpdatedAt' | 'slug' | 'ownerId'>;

export function savedBranding(host: Host): Branding | null {
  if (!host.branding) return null;
  const { enabled, name, accent, background, sites } = host.branding;
  const parsed = brandingSchema.safeParse({ enabled, name, accent, background, sites });
  return parsed.success ? parsed.data : null;
}

export async function guestBrand(host: Host, embedSite?: string): Promise<PublicBrand | null> {
  if (!host.branding?.enabled) return null;
  const branding = savedBranding(host);
  if (!branding || (embedSite !== undefined && !branding.sites.includes(embedSite))) return null;
  try {
    if (!(await hasPremium(host.ownerId))) return null;
  } catch {
    // Access service unavailable. Keep ordinary booking and calendar writes working.
    return null;
  }
  const { name, accent, background } = branding;
  const logo = host.brandLogoUpdatedAt
    ? `/api/public/${host.slug}/logo?v=${host.brandLogoUpdatedAt.getTime()}`
    : null;
  return { name, accent, background, logo };
}
