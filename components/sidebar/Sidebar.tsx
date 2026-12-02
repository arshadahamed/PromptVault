'use client';
import Link from 'next/link';
import { NavItems } from './NavItems';
import { Categories } from './Categories';
import { SidebarFooter } from './SidebarFooter';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { BrandLogoSvg } from '@/components/brand/BrandLogoSvg';
import type { SiteSettings } from '@/lib/settings';

interface Props {
  settings: SiteSettings;
  tabCounts?: Record<string, number>;
  onNavigate?: () => void;
  hideBrandHeader?: boolean;
}

export function Sidebar({ settings, tabCounts, onNavigate, hideBrandHeader = false }: Props) {
  return (
    <aside
      className={
        hideBrandHeader
          ? 'fixed top-[72px] bottom-0 left-0 w-[268px] flex flex-col z-30 overflow-y-auto pt-3 transition-colors duration-200'
          : 'fixed inset-y-0 left-0 w-[268px] flex flex-col z-30 overflow-y-auto transition-colors duration-200'
      }
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderRight: '1px solid var(--border-default)',
        color: 'var(--fg-primary)',
      }}
    >
      {/* Mobile drawer brand header (desktop header lives in unified #site-navbar) */}
      {!hideBrandHeader && (
        <>
          <Link
            href="/"
            onClick={onNavigate}
            aria-label={`${settings.siteName || 'PromptVault'} Home`}
            className="px-4 py-4 flex items-center gap-2 shrink-0 group"
          >
            <BrandLogoSvg
              variant="drawer"
              siteName={settings.siteName || 'PromptVault'}
              className="w-[168px] h-auto shrink-0 block"
            />
          </Link>
          <div className="mx-4 mb-3 h-px" style={{ backgroundColor: 'var(--border-default)' }} />
        </>
      )}

      <NavItems onNavigate={onNavigate} />

      <div className="mx-4 my-3.5 h-px" style={{ backgroundColor: 'var(--border-default)' }} />

      <Categories tabCounts={tabCounts} onNavigate={onNavigate} />

      <div className="flex-1 min-h-4" />

      {/* Segmented Light / Dark / System Theme Control */}
      <div className="px-3.5 pb-3">
        <div className="flex items-center justify-between px-1 mb-1.5">
          <span
            className="text-[10px] font-semibold uppercase tracking-[0.14em]"
            style={{ color: 'var(--fg-subtle)' }}
          >
            Theme Mode
          </span>
          <span
            className="text-[10px] font-mono"
            style={{ color: 'var(--accent-text)' }}
          >
            shadcn · AntD · MUI
          </span>
        </div>
        <ThemeToggle variant="segmented" />
      </div>

      <div className="mx-4 mb-3 h-px" style={{ backgroundColor: 'var(--border-default)' }} />

      <SidebarFooter settings={settings} />
    </aside>
  );
}
