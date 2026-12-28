import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { foreground, lightenColor, type PublicBrand } from '@redmeet/core';
import { ThemeToggle } from '@/components/ThemeToggle';

interface Props {
  color: string;
  brand: PublicBrand | null;
  zone?: string;
  children: ReactNode;
  embedded?: boolean;
}

export function BookingShell({ color, brand, zone, children, embedded }: Props) {
  const style = (brand ? {
    '--primary-color': brand.accent,
    '--highlight-color': brand.accent,
    '--on-accent': foreground(brand.accent),
    '--paper': brand.background,
    '--ink': foreground(brand.background),
    colorScheme: foreground(brand.background) === '#000000' ? 'light' : 'dark',
  } : {
    '--primary-color': color, '--highlight-color': lightenColor(color, 20),
  }) as CSSProperties & Record<`--${string}`, string>;

  return (
    <div data-scheme={style.colorScheme} className={`min-h-screen bg-bg text-text-primary ${brand ? 'host-brand' : ''} ${embedded ? 'booking-embed' : 'pb-10'}`} style={style}>
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          {brand ? (
            <div className="flex min-w-0 items-center gap-3">
              {brand.logo && <img alt="" src={brand.logo} className="max-h-16 max-w-24 rounded-lg object-contain sm:max-h-20 sm:max-w-40" />}
              <span className="text-base font-semibold tracking-tight break-words sm:text-lg">{brand.name}</span>
            </div>
          ) : (
            <Link href="/" className="flex items-center gap-2 transition hover:opacity-80">
              <img src="/icons/redbtn-logo.png" alt="" className="h-7 w-7 rounded-md" />
              <span className="text-sm font-medium">redMeet</span>
            </Link>
          )}
          <div className="flex items-center gap-1">
            {zone && <p className="text-right text-xs text-text-secondary">{zone.replaceAll('_', ' ')}</p>}
            {!brand && <ThemeToggle />}
          </div>
        </div>
      </header>
      {children}
    </div>
  );
}
