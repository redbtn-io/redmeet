import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, PUT } from './route';

const { grant, update, gate } = vi.hoisted(() => ({
  grant: vi.fn(), update: vi.fn(), gate: vi.fn(),
}));
vi.mock('@/lib/api-gate', () => ({
  gate,
  badRequest: () => new Response(null, { status: 400 }),
  notFound: () => new Response(null, { status: 404 }),
}));
vi.mock('@/lib/db', () => ({ getDb: vi.fn() }));
vi.mock('@/lib/branding', () => ({ hasPremium: grant, savedBranding: () => null }));
vi.mock('@/models/meet-host', () => ({ MeetHost: { findOneAndUpdate: update } }));

const branding = { enabled: true, name: 'Studio', accent: '#aabbcc', background: '#fefefe', sites: [] };
const req = (body: object) => new Request('https://meet.example.org/api/v0/branding', {
  method: 'PUT', body: JSON.stringify(body),
});

describe('branding settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.mockResolvedValue({ ok: true, user: { userId: 'owner' } });
    grant.mockResolvedValue(true);
  });

  it('checks a live session before access and rejects non-Premium callers', async () => {
    gate.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 401 }) });
    expect((await PUT(req({ branding }))).status).toBe(401);
    expect(gate).toHaveBeenCalledWith(expect.any(Request), { mutate: true });
    expect(grant).not.toHaveBeenCalled();
    grant.mockResolvedValue(false);
    expect((await PUT(req({ branding }))).status).toBe(403);
    expect(await (await GET(req({}))).json()).toEqual({ premium: false });
    grant.mockRejectedValueOnce(new Error());
    expect((await PUT(req({ branding }))).status).toBe(503);
    expect(update).not.toHaveBeenCalled();
  });

  it('cannot write other hosts, calendar fields, premium flags or invalid images', async () => {
    for (const extra of [{ ownerId: 'x' }, { calendarIds: [] }, { premium: true }, { logo: 'data:image/jpeg;base64,AAAA' }]) {
      expect((await PUT(req({ branding, ...extra }))).status).toBe(400);
    }
    expect(update).not.toHaveBeenCalled();
  });

  it('scopes writes to the caller and preserves the logo until explicitly cleared', async () => {
    update.mockReturnValue({ select: () => ({ slug: 'studio' }) });
    expect((await PUT(req({ branding }))).status).toBe(200);
    expect(update).toHaveBeenCalledWith({ ownerId: 'owner' }, { $set: { branding } }, expect.any(Object));
    const disabled = { ...branding, enabled: false };
    expect((await PUT(req({ branding: disabled, logo: null }))).status).toBe(200);
    expect(update).toHaveBeenLastCalledWith({ ownerId: 'owner' }, { $set: {
      branding: disabled, brandLogo: null, brandLogoUpdatedAt: null,
    } }, expect.any(Object));
  });
});
