import { z } from 'zod';

export const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #dc2626');

/** Exact HTTPS sites only. The result is also safe as one CSP frame-ancestors source. */
export function siteOrigin(input: string): string | null {
  const value = input.trim();
  if (!value || value.length > 280 || /[^a-z0-9.:/-]/i.test(value)) return null;
  if (!/^(?:https:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?\/?$/i.test(value)) return null;
  try {
    const url = new URL(/^https:/i.test(value) ? value : 'https://' + value);
    return url.hostname.length <= 253 ? url.origin : null;
  } catch {
    return null;
  }
}

export const brandingSchema = z.strictObject({
  enabled: z.boolean(),
  name: z.string().trim().min(1, 'Enter a business name.').max(70)
    .regex(/^[^<>\p{Cc}]+$/u, 'Use a single line of plain text.'),
  accent: hexColorSchema,
  background: hexColorSchema,
  sites: z.array(z.string().transform((input, ctx) => {
    const site = siteOrigin(input);
    if (site) return site;
    ctx.addIssue({ code: 'custom', message: 'Enter a website like example.com without a page path.' });
    return z.NEVER;
  })).max(5, 'You can add up to five websites.').transform((sites) => [...new Set(sites)]),
});

export type Branding = z.infer<typeof brandingSchema>;
export type PublicBrand = Pick<Branding, 'name' | 'accent' | 'background'> & { logo: string | null };

export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
export const brandingUpdateSchema = z.strictObject({
  branding: brandingSchema,
  // Omitted keeps the saved image. Explicit null removes it.
  logo: z.string().max(Math.ceil(MAX_LOGO_BYTES / 3) * 4 + 32)
    .regex(/^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+=*$/, 'Use a PNG, JPEG or WebP logo.')
    .nullable().optional(),
});

export function embedCode(origin: string, slug: string, site: string): string {
  const src = new URL('/book/' + encodeURIComponent(slug) + '/embed', origin);
  src.searchParams.set('site', site);
  return `<iframe title="Book an appointment" src="${src.href}" width="100%" height="800" style="border:0;display:block;border-radius:16px"></iframe>`;
}

/** Higher-contrast foreground for an arbitrary sRGB swatch. */
export function foreground(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.179 ? '#000000' : '#ffffff';
}
