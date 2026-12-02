import { AppProvider } from '@/context/AppContext';
import { AdminThemeProvider } from '@/context/AdminThemeContext';
import { Sidebar } from '@/components/sidebar/Sidebar';
import { MobileHeader } from '@/components/sidebar/MobileHeader';
import { ModalRoot } from '@/components/modals/ModalRoot';
import { BrandIntro } from '@/components/brand/BrandIntro';
import { getSettings } from '@/lib/settings';
import { getTabCounts } from '@/lib/db';

export const revalidate = 60;

export default async function GalleryLayout({ children }: { children: React.ReactNode }) {
  const [settings, tabCounts] = await Promise.all([
    getSettings(),
    getTabCounts(),
  ]);

  return (
    <AdminThemeProvider>
      <AppProvider>
        <BrandIntro
          siteName={settings.siteName || 'PromptVault'}
          tagline={settings.siteTagline || 'AI Prompt & Vibe Coding Studio'}
        />
        <MobileHeader siteName={settings.siteName} settings={settings} tabCounts={tabCounts} />
        <div
          className="flex min-h-screen pt-14 md:pt-0 transition-colors duration-200"
          style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--fg-primary)' }}
        >
          <div className="hidden md:block w-[268px] shrink-0" />
          <div className="hidden md:block">
            <Sidebar settings={settings} tabCounts={tabCounts} hideBrandHeader />
          </div>
          <main className="flex-1 min-w-0 overflow-x-hidden">{children}</main>
        </div>
        <ModalRoot />
      </AppProvider>
    </AdminThemeProvider>
  );
}
