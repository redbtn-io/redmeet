'use client';

import { useEffect, useState } from 'react';
import { brandingSchema, embedCode, foreground, MAX_LOGO_BYTES, type Branding } from '@redmeet/core';
import { CopyButton } from '@/components/CopyButton';
import { Card } from '../ui';

type Settings = { premium: true; slug: string; branding: Branding | null; logo: string | null };
type Access = Settings | { premium: false };
const field = 'mt-1 block w-full rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary';
const label = 'block text-sm font-medium';

function Swatch({ title, color, change }: { title: string; color: string; change: (hex: string) => void }) {
  // Keep partially typed hex values editable without painting invalid CSS.
  const [text, setText] = useState(color);
  return (
    <div className="min-w-0">
      <div className={label}>
        {title}
        <span className="mt-1 flex items-center gap-2 rounded-lg border border-border bg-bg-primary px-2 py-1.5">
          <input type="color" aria-label={title} value={color} className="h-7 w-8 shrink-0 cursor-pointer bg-transparent"
            onChange={(e) => { change(e.target.value); setText(e.target.value); }} />
          <input type="text" maxLength={7} aria-label={title + ' hex'} value={text} pattern="#[0-9a-fA-F]{6}"
            required className="min-w-0 flex-1 bg-transparent font-mono text-sm"
            onChange={(e) => {
              const hex = e.target.value;
              setText(hex);
              if (/^#[0-9a-f]{6}$/i.test(hex)) change(hex);
            }} />
        </span>
      </div>
    </div>
  );
}

export function BrandingCard({ name, color, bookingUrl }: { name: string; color: string; bookingUrl: string }) {
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/v0/branding', { signal: abort.signal, cache: 'no-store' }).then(async (r) => {
      if (!r.ok) throw new Error();
      setAccess(await r.json());
    }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [retry, bookingUrl]);

  return (
    <Card className="min-w-0">
      <div className="flex flex-wrap items-center gap-2" id="branding">
        <h3 className="font-semibold">Branding &amp; embed</h3>
        <span className="rounded-full border border-border px-2 py-0.5 text-xs font-medium">Premium</span>
      </div>
      {error ? (
        <button className="mt-4 text-sm underline" onClick={() => { setError(false); setRetry(retry + 1); }}>
          Couldn’t check access. Retry
        </button>
      ) : !access ? <p className="mt-4 text-sm">Checking access…</p>
        : access.premium ? <BrandEditor initial={access} slug={access.slug} name={name} color={color} />
        : <p className="mt-3 text-sm leading-relaxed text-text-secondary">
            Premium lets you replace redMeet branding with your own name, logo and colours and take bookings on your website.
            Your booking link and profile colour are included on the free plan.
          </p>}
    </Card>
  );
}

function BrandEditor({ initial, slug, name, color }: { initial: Settings; slug: string; name: string; color: string }) {
  const [stored, setStored] = useState(initial);
  const [draft, setDraft] = useState<Branding>(initial.branding ?? {
    name, enabled: true, accent: color, background: '#fafafa', sites: [],
  });
  const [sites, setSites] = useState(draft.sites.join('\n'));
  const [image, setImage] = useState<string | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const logo = image === undefined ? stored.logo : image;

  function selectLogo(file: File) {
    setSaved(false);
    setError('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > MAX_LOGO_BYTES) {
      return setError('Choose a JPEG, PNG or WebP up to 2 MB.');
    }
    setBusy(true);
    const reader = new FileReader();
    reader.onload = () => setImage(String(reader.result));
    reader.onerror = () => setError('Could not read the logo.');
    reader.onloadend = () => setBusy(false);
    reader.readAsDataURL(file);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const result = brandingSchema.safeParse({ ...draft, sites: sites.split(/[\n,]/).map(v => v.trim()).filter(Boolean) });
    if (!result.success) return setError(result.error.issues[0]!.message);
    setBusy(true);
    try {
      const response = await fetch('/api/v0/branding', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branding: result.data, logo: image }),
      });
      const payload = await response.json();
      if (!response.ok) return setError(payload.error || 'Could not save branding.');
      setStored(payload);
      setDraft(payload.branding);
      setSites(payload.branding.sites.join('\n'));
      setImage(undefined);
      setSaved(true);
    } catch {
      setError('Could not save branding. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={save} onChange={() => setSaved(false)}>
        <fieldset className="mt-4 min-w-0 space-y-4" disabled={busy}>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
            Replace redMeet branding on guest pages
          </label>
          <label className={label}>
            Business name
            <input type="text" className={field} maxLength={70} value={draft.name} required onChange={e => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <label className="cursor-pointer rounded-lg border border-border px-3 py-2 text-sm font-medium focus-within:ring-2">
              {logo ? 'Replace logo' : 'Upload logo'}
              <input type="file" className="sr-only" accept="image/png,image/jpeg,image/webp"
                onChange={e => { const file = e.target.files?.[0]; if (file) selectLogo(file); e.target.value = ''; }} />
            </label>
            {logo && <button type="button" className="text-sm underline" onClick={() => { setImage(null); setSaved(false); }}>Remove</button>}
            <span className="text-xs text-text-secondary">PNG, JPEG or WebP · 2 MB</span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Swatch title="Accent" color={draft.accent} change={accent => setDraft({ ...draft, accent })} />
            <Swatch title="Background" color={draft.background} change={background => setDraft({ ...draft, background })} />
          </div>
          <div className="rounded-xl border border-border p-5 text-center" style={{ backgroundColor: draft.background, color: foreground(draft.background) }}>
            {logo && <img alt="Logo preview" src={logo} className="mx-auto mb-2 max-h-20 max-w-full rounded-lg object-contain" />}
            <p className="font-semibold break-words">{draft.name}</p>
            <p className="mt-1 text-xs">Meet with {name}</p>
            <span className="mt-3 inline-block rounded-lg px-4 py-2 text-sm font-medium" style={{ background: draft.accent, color: foreground(draft.accent) }}>Select a time</span>
          </div>
          <label className={label}>
            Websites for embedding <span className="text-xs font-normal text-text-secondary">(optional)</span>
            <textarea className={field} rows={2} placeholder="example.com" value={sites} onChange={e => setSites(e.target.value)} />
            <span className="mt-1 block text-xs font-normal text-text-secondary">
              Up to five HTTPS sites, one per line. Add www separately if you use both. Save to get the HTML.
            </span>
          </label>
          {!draft.enabled && <p className="text-sm">Saving with branding off restores redMeet and turns off all embeds. Your design stays saved.</p>}
          <button type="submit" className="rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60">{busy ? 'Working…' : 'Save branding'}</button>
          {error && <p role="alert" className="text-sm">{error}</p>}
          {saved && <p role="status" className="text-sm">Branding saved.</p>}
        </fieldset>
      </form>
      {stored.branding?.enabled && (
        <div className="mt-4 space-y-3 border-t border-border pt-4 text-sm">
          <a href={'/' + slug} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">View live booking page ↗</a>
          {stored.branding.sites.length > 0 && <p className="text-text-secondary">Paste the matching code into an HTML block on your booking page. Design changes appear automatically.</p>}
          {stored.branding.sites.map(site => {
            const code = embedCode(window.location.origin, slug, site);
            return (
              <div key={site}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="break-all">{new URL(site).host}</span>
                  <CopyButton text={code} label="Copy HTML" />
                </div>
                <textarea readOnly aria-label={'Embed HTML for ' + site} className={field + ' font-mono text-xs'} value={code} onFocus={e => e.target.select()} rows={3} />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
