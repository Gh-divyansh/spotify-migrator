'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';

const CHECKLIST = [
  {
    title: 'Active Spotify Premium on the app owner account',
    detail:
      'Spotify’s 2026 Personal Tier rules require an active Premium subscription on the developer account that owns the Client ID.',
  },
  {
    title: 'Both SOURCE and DESTINATION allowlisted',
    detail:
      'In the Spotify Developer Dashboard under User Management, add the exact name and email of both Spotify accounts (Personal Tier allows up to 5 users).',
  },
  {
    title: 'Exact redirect URI registered',
    detail:
      'Add http://127.0.0.1:4000/auth/spotify/callback in your Spotify app settings — 127.0.0.1 is not interchangeable with localhost.',
  },
  {
    title: 'Root .env configured & SQLite migrated',
    detail:
      'Set SPOTIFY_CLIENT_ID, DATABASE_URL, and a 64-hex-char TOKEN_ENCRYPTION_KEY, then run npm run db:migrate once before launching.',
  },
];

const SUPPORT_MATRIX = [
  { item: 'Public & private playlists (names, descriptions, ordering, repeats)', status: 'SUPPORTED', note: 'Batched via POST /playlists/{id}/items (max 100 URIs/request).' },
  { item: 'Liked Songs', status: 'SUPPORTED', note: 'Unified PUT /me/library (max 40 URIs/request) with pre-write contains check.' },
  { item: 'Saved Albums', status: 'SUPPORTED', note: 'Unified PUT /me/library; skips already-saved items.' },
  { item: 'Followed Artists', status: 'SUPPORTED', note: 'Strictly conservative — never auto-follows ambiguous names.' },
  { item: 'Collaborative playlist state', status: 'PARTIAL', note: 'Recreated as private playlists; invite collaborators manually.' },
  { item: 'Original added_at timestamps', status: 'UNSUPPORTED', note: 'Spotify Web API does not accept historical save timestamps.' },
  { item: 'Full listening history import', status: 'UNSUPPORTED', note: 'Import Spotify’s JSON export on /scanner for a local archival report.' },
  { item: 'Followers, recommendations, offline downloads, subscription', status: 'UNSUPPORTED', note: 'Not exposed or writable via Spotify Web API.' },
];

const FAQ = [
  {
    q: 'Why did my migration create empty playlists or skip every song?',
    a: 'If matching was not completed before starting migration, TrackMatch rows are missing and items are skipped. The app now blocks /migration/start until every track is matched, and matches valid global Spotify IDs directly in seconds.',
  },
  {
    q: 'Will re-running migration create duplicate playlists?',
    a: 'No — as long as you keep the same snapshot. Every created playlist stores its destinationPlaylistId in SQLite and is reused automatically on retry.',
  },
  {
    q: 'I get HTTP 409 duplicate_account_role when connecting DESTINATION',
    a: 'Your browser was still signed into the SOURCE Spotify account. Click Connect again and switch accounts in Spotify’s authorization prompt (show_dialog=true is enabled).',
  },
  {
    q: 'I get invalid_state on OAuth callback',
    a: 'OAuth CSRF states are single-use and kept in memory for 10 minutes. Restart the Connect flow from /accounts if the API server restarted mid-login.',
  },
  {
    q: 'I hit HTTP 403 RESTRICTED_BY_TIER',
    a: 'Verify both accounts are allowlisted in the Spotify Developer Dashboard and the app owner account still has active Spotify Premium.',
  },
  {
    q: 'Is my old Spotify account ever modified or deleted?',
    a: 'No. Every request to SOURCE is strictly read-only (GET only). Credentials for both accounts stay encrypted with AES-256-GCM in your local SQLite database.',
  },
];

export default function GuidePage() {
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">User Guide</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Everything you need to run a safe, complete migration without touching your source account.
          </p>
        </div>
        <Link
          href="/accounts"
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
        >
          Start Step 1: Connect
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <h2 className="text-base font-semibold text-zinc-100">Before You Start</h2>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {CHECKLIST.map((item) => (
            <div
              key={item.title}
              className="flex items-start gap-3 rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-3.5"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <div className="text-sm font-medium text-zinc-100">{item.title}</div>
                <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{item.detail}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <h2 className="text-base font-semibold text-zinc-100">
          What Transfers vs What Spotify Blocks
        </h2>
        <p className="mt-0.5 text-xs text-zinc-400">
          Honest classification verified against Spotify’s 2026 Web API documentation.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-800 text-zinc-400">
              <tr>
                <th className="py-2 pr-4 font-medium">Data Type</th>
                <th className="py-2 pr-4 font-medium">Support</th>
                <th className="py-2 font-medium">Notes / Alternative</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {SUPPORT_MATRIX.map((row) => (
                <tr key={row.item}>
                  <td className="py-2.5 pr-4 font-medium text-zinc-200">{row.item}</td>
                  <td className="py-2.5 pr-4">
                    {row.status === 'SUPPORTED' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Supported
                      </span>
                    ) : row.status === 'PARTIAL' ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-amber-300">
                        Partial
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-800 px-2.5 py-0.5 text-zinc-400">
                        <XCircle className="h-3 w-3" /> Unsupported
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 text-zinc-400">{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <h2 className="text-base font-semibold text-zinc-100">Troubleshooting</h2>
        <div className="mt-3 divide-y divide-zinc-800">
          {FAQ.map((entry, idx) => {
            const open = openFaq === idx;
            return (
              <div key={entry.q} className="py-2.5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(open ? null : idx)}
                  className="flex w-full items-center justify-between gap-3 py-1 text-left text-sm font-medium text-zinc-200 hover:text-emerald-300"
                >
                  <span>{entry.q}</span>
                  {open ? (
                    <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-4 w-4 shrink-0 text-zinc-500" />
                  )}
                </button>
                {open && (
                  <p className="mt-1.5 pr-6 text-xs leading-relaxed text-zinc-400">
                    {entry.a}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
          <div className="flex items-center gap-2 text-emerald-400">
            <Lock className="h-4 w-4" />
            <h3 className="text-sm font-semibold text-zinc-100">Local Encryption Model</h3>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            OAuth 2.0 Authorization Code with PKCE (S256) keeps credentials out of browser URLs and frontend memory. Access and refresh tokens are encrypted at rest with AES-256-GCM using your local TOKEN_ENCRYPTION_KEY in a separate SQLite table.
          </p>
        </div>
        <div className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
          <div className="flex items-center gap-2 text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
            <h3 className="text-sm font-semibold text-zinc-100">Crash Recovery & Safety</h3>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-zinc-400">
            Every playlist creation and batch write is persisted with a unique idempotency key in SQLite WAL mode. Restarting the worker resets orphaned IN_PROGRESS operations and resumes safely without duplicating completed batches.
          </p>
        </div>
      </section>
    </div>
  );
}
