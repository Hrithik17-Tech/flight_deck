import { AnimatePresence, motion } from 'framer-motion';
import { useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useStore } from '../store/useStore';
import { cn } from '../ui/cn';
import { Toaster } from '../ui/Toaster';
import { PoaWaitingNotifier } from '../features/poa/PoaWaiting';
import { SimClockDriver, ThemeEffect } from './Effects';
import { MissionCelebration, MissionsDrawer } from './Missions';
import { NightReportModal } from './NightReport';
import { ScreenGate } from './ScreenGate';
import { ScreenGuide } from './ScreenGuide';
import { ScreenTech } from './ScreenTech';
import { Sidebar } from './Sidebar';
import { TopBar, ViewToggles } from './TopBar';

export function AppShell({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState(false);
  const [missions, setMissions] = useState(false);
  const location = useLocation();
  const sidebarOpen = useStore((s) => s.prefs.sidebar);
  const expert = useStore((s) => s.prefs.depth === 'expert');
  return (
    <div className="min-h-screen">
      <div className="fd-backdrop" aria-hidden="true" />
      <ThemeEffect />
      <SimClockDriver />
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-100 focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2">
        Skip to content
      </a>
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-30 hidden w-62 border-r border-line bg-bg-2/60 backdrop-blur transition-[transform,visibility] duration-200 lg:block',
          !sidebarOpen && 'lg:invisible lg:-translate-x-full',
        )}
        aria-label="Menu"
      >
        <Sidebar docked />
      </aside>
      <AnimatePresence>
        {menu && (
          <motion.div className="fixed inset-0 z-50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/40" onClick={() => setMenu(false)} aria-hidden="true" />
            <motion.aside initial={{ x: -260 }} animate={{ x: 0 }} exit={{ x: -260 }} className="absolute inset-y-0 left-0 w-66 border-r border-line bg-bg" onClick={() => setMenu(false)}>
              <Sidebar />
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
      <div className={cn('transition-[padding] duration-200', sidebarOpen ? 'lg:pl-62' : 'lg:pl-0')}>
        <TopBar onMenu={() => setMenu(true)} onMissions={() => setMissions(true)} />
        <div className={cn('flex justify-end px-3 pt-3 sm:px-5', expert ? '2xl:hidden' : 'xl:hidden')}>
          <ViewToggles />
        </div>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-375 px-3 pt-6 pb-16 outline-none sm:px-6">
          {/* A keyed fade-in only. An exit animation (AnimatePresence mode="wait") could hang and leave the page blank. */}
          <motion.div key={location.pathname} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}>
            <ScreenGate>
              <ScreenTech />
              <ScreenGuide />
              {children}
            </ScreenGate>
          </motion.div>
        </main>
      </div>
      <MissionsDrawer open={missions} onClose={() => setMissions(false)} />
      <MissionCelebration />
      <NightReportModal />
      <Toaster />
      <PoaWaitingNotifier />
    </div>
  );
}
