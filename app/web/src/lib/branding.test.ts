import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { Entitlement } from '@redbtn/redauth';
import {
  brandingSchema, brandingUpdateSchema, embedCode, foreground, siteOrigin,
} from '@redmeet/core';

import { cleanLogo } from '@/lib/brand-logo';
import { guestBrand, includesPremium } from '@/lib/branding';
import { guestMetadata } from '@/lib/guest-metadata';
import { proxy } from '@/proxy';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/lib/session', () => ({ getAuth: () => ({ getConnection: async () => ({}) }) }));
vi.mock('@redbtn/redauth', async (load) => ({
  ...await load<typeof import('@redbtn/redauth')>(),
  getUserModel: () => ({ findById: (id: string) => ({ select: () => ({ lean: () => read(id) }) }) }),
}));

const branding = {
  enabled: true, name: 'West Studio', accent: '#ab4523', background: '#fafafa', sites: ['https://example.org'],
};
const host = { slug: 'studio', ownerId: 'studio-owner', branding, brandLogoUpdatedAt: new Date() };
const premium: Entitlement = { key: 'redmeet.premium', product: 'redmeet', status: 'active' };

describe('Premium access', () => {
  it('recognises only current personal Premium and suite access', () => {
    expect(includesPremium([premium])).toBe(true);
    expect(includesPremium([{ ...premium, product: 'redsuite', key: 'redsuite', status: 'trialing' }])).toBe(true);
    expect(includesPremium()).toBe(false);
    expect(includesPremium([
      { ...premium, status: 'past_due' },
      { ...premium, key: 'redmeet.other' },
      { ...premium, product: 'unrelated' },
      { ...premium, startsAt: new Date(Date.now() + 86400000) },
      { ...premium, endsAt: new Date(0) },
      { ...premium, orgId: 'org' },
    ])).toBe(false);
  });

  it('uses only the owner, never projects sites, and fails closed on downgrade or outage', async () => {
    read.mockResolvedValueOnce({ entitlements: [premium] });
    const brand = await guestBrand(host, 'https://example.org');
    expect(read).toHaveBeenCalledWith(host.ownerId);
    expect(brand).toEqual({
      name: branding.name, accent: branding.accent, background: branding.background,
      logo: expect.stringMatching(/^\/api\/public\/studio\/logo/),
    });
    expect(JSON.stringify(guestMetadata(brand, 'Book'))).not.toMatch(/redbtn|redMeet/i);
    expect(await guestBrand(host, 'https://www.example.org')).toBeNull();
    expect(await guestBrand({ ...host, branding: { ...branding, enabled: false } })).toBeNull();
    expect(await guestBrand({ ...host, branding: null })).toBeNull();
    read.mockResolvedValueOnce({ entitlements: [] }).mockRejectedValueOnce(new Error());
    expect(await guestBrand(host)).toBeNull();
    expect(await guestBrand(host)).toBeNull();
  });
});

describe('embedding and logo validation', () => {
  it('canonicalizes bare domains and rejects injected or ambiguous sites', () => {
    expect(siteOrigin('Example.ORG/')).toBe('https://example.org');
    expect(brandingSchema.parse({ ...branding, sites: ['example.org', 'https://example.org:443/'] }).sites)
      .toEqual(branding.sites);
    for (const site of ['http://example.org', '*.example.org', 'example.org; script-src', 'https://x@y.test',
      'example.org/path', 'example.org,example.net', 'foo.test?x', 'example.org\\evil', 'example.org:99999']) {
      expect(siteOrigin(site)).toBeNull();
    }
    const code = embedCode('https://meet.example.org', 'studio', branding.sites[0]!);
    expect(code).toContain('https://meet.example.org/book/studio/embed?site=https%3A%2F%2Fexample.org');
  });

  it('scopes the CSP exception to one public embed with one valid site', async () => {
    const csp = async (path: string) => {
      const response = await proxy(new NextRequest('https://meet.example.org' + path, {
        headers: { 'x-redmeet-embed-site': 'https://untrusted.example' },
      }));
      return response.headers.get('content-security-policy');
    };
    expect(await csp('/book/studio/embed?site=example.org')).toContain('frame-ancestors https://example.org;');
    for (const path of ['/studio?site=example.org', '/studio/call?site=example.org', '/join/abc?site=example.org',
      '/book/studio/embed', '/book/studio/embed?site=x.org&site=y.org', '/book/studio/embed?site=*.test']) {
      expect(await csp(path)).toContain("frame-ancestors 'none'");
    }
  });

  it('rejects unsafe names, style values, access fields and non-image uploads', async () => {
    expect(brandingSchema.safeParse({ ...branding, name: 'x\nInjected' }).success).toBe(false);
    expect(brandingSchema.safeParse({ ...branding, accent: 'url(example.org)' }).success).toBe(false);
    expect(brandingUpdateSchema.safeParse({ branding, ownerId: 'another' }).success).toBe(false);
    expect(brandingUpdateSchema.safeParse({ branding, premium: true }).success).toBe(false);
    expect(brandingUpdateSchema.safeParse({ branding, logo: 'data:image/svg+xml;base64,AA==' }).success).toBe(false);
    await expect(cleanLogo('data:image/png;base64,' + Buffer.from('<svg/>').toString('base64'))).rejects.toThrow();
    expect(foreground('#ffffff')).toBe('#000000');
    expect(foreground('#111111')).toBe('#ffffff');
  });

  it('re-encodes uploaded pixels, bounding dimensions and stripping metadata', async () => {
    const png = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: '#fff' } })
      .withMetadata().png().toBuffer();
    const logo = await cleanLogo('data:image/png;base64,' + png.toString('base64'));
    const meta = await sharp(Buffer.from(logo.split(',')[1]!, 'base64')).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.height).toBeLessThanOrEqual(512);
    expect(meta.exif).toBeUndefined();
  });
});
