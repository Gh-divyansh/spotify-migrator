'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  ArrowRightLeft,
  BookOpen,
  FileBarChart2,
  GitCompareArrows,
  LayoutDashboard,
  Radar,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { apiFetch, getCached, setCached } from '@/lib/api';
import type { PublicAccount } from '@/types/api';

const navItems = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/accounts', label: 'Accounts', icon: Users },
  { href: '/scanner', label: 'Scanner', icon: Radar },
  { href: '/preview', label: 'Preview', icon: GitCompareArrows },
  { href: '/progress', label: 'Progress', icon: Activity },
  { href: '/report', label: 'Report', icon: FileBarChart2 },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [sourceOk, setSourceOk] = useState(false);
  const [destOk, setDestOk] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const probe = async () => {
      if (document.hidden) return;
      try {
        await apiFetch<{ status: string }>('/health');
        const acc =
          getCached<{ accounts: PublicAccount[] }>('accounts') ??
          setCached('accounts', await apiFetch<{ accounts: PublicAccount[] }>('/accounts'));
        if (cancelled) return;
        setApiOnline(true);
        setSourceOk(acc.accounts.some((a) => a.role === 'SOURCE' && a.isConnected));
        setDestOk(acc.accounts.some((a) => a.role === 'DESTINATION' && a.isConnected));
      } catch {
        if (!cancelled) {
          setApiOnline(false);
          setSourceOk(false);
          setDestOk(false);
        }
      }
    };
    void probe();
    const timer = setInterval(() => void probe(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 md:flex">
      <aside className="border-b border-zinc-800/80 bg-[#0d0d10] md:sticky md:top-0 md:flex md:h-screen md:w-64 md:shrink-0 md:flex-col md:border-b-0 md:border-r">
        <Link href="/" className="flex items-center gap-3 px-5 py-5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
            <ArrowRightLeft className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-zinc-100">
              Library Migrator
            </div>
            <div className="text-[11px] text-zinc-500">Local-first transfer</div>
          </div>
        </Link>

        <nav
          aria-label="Primary navigation"
          className="flex gap-1 overflow-x-auto px-3 pb-3 md:flex-1 md:flex-col md:gap-1 md:pb-4"
        >
          <div className="hidden px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-600 md:block">
            Workflow
          </div>
          {navItems.map((item) => {
            const active =
              item.href === '/'
                ? pathname === '/'
                : pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            );
          })}

          <div className="hidden px-3 pt-5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-600 md:block">
            Help
          </div>
          <Link
            href="/guide"
            className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              pathname.startsWith('/guide')
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            <span>User Guide</span>
          </Link>
        </nav>

        <div className="hidden space-y-2.5 border-t border-zinc-800/80 p-4 md:block">
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3 text-[11px]">
            <div className="flex items-center justify-between text-zinc-400">
              <span>Local API</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
                <span
                  className={`h-2 w-2 rounded-full ${
                    apiOnline === true
                      ? 'bg-emerald-400'
                      : apiOnline === false
                        ? 'bg-rose-400'
                        : 'bg-zinc-600'
                  }`}
                />
                {apiOnline === true ? 'Online' : apiOnline === false ? 'Offline' : 'Checking'}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-zinc-800/70 pt-2 text-zinc-500">
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-1.5 w-1.5 rounded-full ${sourceOk ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                SRC
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-1.5 w-1.5 rounded-full ${destOk ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                DST
              </span>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-zinc-900/40 px-3 py-2.5 text-[11px] leading-snug text-zinc-500">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400/80" />
            <span>Read-only source · AES-256-GCM vault on localhost.</span>
          </div>
        </div>
      </aside>

      <main className="flex-1 px-4 py-6 sm:px-8 md:py-8">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
