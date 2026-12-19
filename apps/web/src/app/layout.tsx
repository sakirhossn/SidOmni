import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import React from 'react';
import type { ThemeMode } from '@/components/theme/theme-toggle';
import './globals.css';

export const metadata: Metadata = {
  title: 'SidOmni — Unified Commerce Management System',
  description: 'One Platform. Every Channel.',
  icons: {
    icon: '/brand/sidomni-icon.svg',
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const headerStore = await headers();
  const nonce = headerStore.get('x-nonce') ?? undefined;
  const rawTheme = cookieStore.get('sidomni_theme')?.value;
  const theme: ThemeMode =
    rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : 'system';

  const htmlClass =
    theme === 'light'
      ? `${GeistSans.variable} ${GeistMono.variable} light`
      : theme === 'dark'
        ? `${GeistSans.variable} ${GeistMono.variable} dark`
        : `${GeistSans.variable} ${GeistMono.variable}`;

  return (
    <html lang="en" className={htmlClass} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
      </head>
      <body>
        {theme === 'system' && (
          <script
            nonce={nonce}
            dangerouslySetInnerHTML={{
              __html: `(function(){try{var d=window.matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.classList.add(d?'dark':'light');}catch(e){}})();`,
            }}
          />
        )}
        {children}
      </body>
    </html>
  );
}
