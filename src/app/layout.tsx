import type { Metadata, Viewport } from 'next';

import { Brand } from '@/components/brand';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'CUE — Event ticketing', template: '%s · CUE' },
  description: 'Simple event tickets and secure checkout in South Africa.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f7f2',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-ZA">
      <body>
        <div className="flex min-h-screen flex-col">
          <header className="no-print mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-5 sm:px-8">
            <Brand />
            <span className="rounded-full border border-forest/15 bg-white/70 px-3 py-1.5 text-xs font-semibold text-forest">
              Secure ticketing
            </span>
          </header>
          <div className="flex-1">{children}</div>
          <footer className="no-print mx-auto w-full max-w-7xl px-5 py-8 text-xs text-ink/50 sm:px-8">
            CUE · South African event ticketing
          </footer>
        </div>
      </body>
    </html>
  );
}
