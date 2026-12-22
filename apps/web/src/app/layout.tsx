import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import { AppShell } from '@/components/AppShell';
import './globals.css';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: {
    default: 'Library Migrator — Local-First Spotify Account Migration Tool',
    template: '%s · Library Migrator',
  },
  description:
    'Safely inspect, snapshot, match, migrate, and verify supported Spotify account data locally with PKCE OAuth and AES-256-GCM encryption.',
  openGraph: {
    title: 'Library Migrator — Local-First Spotify Account Migration Tool',
    description:
      'Dual-account OAuth 2.0 PKCE, read-only source snapshots, conservative matching, crash-recoverable SQLite worker, and verified CSV/JSON reports.',
    type: 'website',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`dark ${inter.variable} ${jetbrainsMono.variable}`}>
      <body className="min-h-screen antialiased selection:bg-emerald-500/30 selection:text-emerald-100">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
