'use client';
import { useState } from 'react';
import { Menu, X, Search } from 'lucide-react';
import Link from 'next/link';
import { Sidebar } from './Sidebar';
import type { SiteSettings } from '@/lib/settings';
import { useApp } from '@/context/AppContext';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { BrandLogoSvg } from '@/components/brand/BrandLogoSvg';

interface Props {
  siteName: string;
  settings: SiteSettings;
  tabCounts?: Record<string, number>;
}

/**
 * Unified responsive brand navbar (`#site-navbar`) holding the single canonical
 * `#nav-brand-svg` on BOTH desktop (>=768px, docked atop the 268px sidebar) and
 * mobile (<768px, fixed top header bar) so `getBoundingClientRect()` always
 * measures its exact final screen coordinates without `display: none`.
 */
export function MobileHeader({ siteName, settings, tabCounts }: Props) {
  const [open, setOpen] = useState(false);
  const { isAdmin, openModal } = useApp();

  return (
    <>
      <header
        id="site-navbar"
        className="fixed top-0 left-0 right-0 md:right-auto md:w-[268px] z-[35] flex items-center gap-2 px-3.5 md:px-4 h-14 md:h-[72px] transition-colors duration-200"
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="md:hidden w-9 h-9 flex items-center justify-center rounded-xl transition-colors cursor-pointer shrink-0 theme-surface theme-surface-hover"
          aria-label="Open menu"
        >
          <Menu size={18} />
        </button>

        <Link
          href="/"
          aria-label={`${siteName || 'PromptVault'} Home`}
          className="flex items-center gap-2 flex-1 md:flex-initial min-w-0 group"
        >
          <BrandLogoSvg
            id="nav-brand-svg"
            variant="nav"
            siteName={siteName || 'PromptVault'}
            className="w-[138px] md:w-[184px] h-auto shrink-0 block"
          />
          <span
            className="hidden md:inline-flex items-center text-[9.5px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md shrink-0"
            style={{
              backgroundColor: 'var(--accent-soft)',
              color: 'var(--accent-text)',
              border: '1px solid var(--accent-border)',
            }}
          >
            PRO
          </span>
        </Link>

        {/* Desktop sidebar header hairline separator */}
        <div
          className="hidden md:block pointer-events-none absolute bottom-0 left-4 right-4 h-px"
          style={{ backgroundColor: 'var(--border-default)' }}
        />

        <div className="md:hidden flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => openModal('search')}
            aria-label="Search prompts"
            className="w-9 h-9 flex items-center justify-center rounded-xl cursor-pointer theme-surface theme-surface-hover"
          >
            <Search size={15} />
          </button>

          <ThemeToggle variant="icon" />

          {isAdmin ? (
            <Link
              href="/admin"
              className="flex items-center px-3 h-8 rounded-full text-[11px] font-semibold text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #7c3aed, #06b6d4)' }}
            >
              Admin
            </Link>
          ) : (
            <Link
              href="/login"
              className="flex items-center px-3 h-8 rounded-full text-[11px] font-semibold shrink-0 theme-surface theme-surface-hover"
            >
              Login
            </Link>
          )}
        </div>
      </header>

      {open && (
        <>
          <div
            className="md:hidden fixed inset-0 z-40 bg-black/65 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="md:hidden fixed inset-y-0 left-0 z-50 w-[268px] shadow-2xl">
            <Sidebar
              settings={settings}
              tabCounts={tabCounts}
              onNavigate={() => setOpen(false)}
            />
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="absolute top-3.5 right-3 w-8 h-8 flex items-center justify-center rounded-full cursor-pointer theme-surface"
              aria-label="Close menu"
            >
              <X size={15} />
            </button>
          </div>
        </>
      )}
    </>
  );
}
