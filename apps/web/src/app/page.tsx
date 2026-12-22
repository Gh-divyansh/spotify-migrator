'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Circle,
  Disc3,
  Heart,
  ListMusic,
  Lock,
  RefreshCw,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { StatusBadge } from '@/components/StatusBadge';
import { apiFetch, getCached, setCached } from '@/lib/api';
import type {
  CapabilitiesResponse,
  MigrationPreview,
  MigrationStatusResponse,
  PublicAccount,
  SnapshotInventory,
} from '@/types/api';

interface WorkflowStep {
  num: number;
  label: string;
  done: boolean;
  href: string;
  hint: string;
}

export default function DashboardPage() {
  const [accounts, setAccounts] = useState<PublicAccount[]>(
    () => getCached<{ accounts: PublicAccount[] }>('accounts')?.accounts ?? [],
  );
  const [caps, setCaps] = useState<CapabilitiesResponse | null>(
    () => getCached<CapabilitiesResponse>('capabilities') ?? null,
  );
  const [inventory, setInventory] = useState<SnapshotInventory | null>(
    () => getCached<SnapshotInventory>('inventory') ?? null,
  );
  const [preview, setPreview] = useState<MigrationPreview | null>(
    () => getCached<MigrationPreview>('preview') ?? null,
  );
  const [status, setStatus] = useState<MigrationStatusResponse | null>(
    () => getCached<MigrationStatusResponse>('status') ?? null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !getCached('accounts'));

  const load = async (force = false) => {
    if (!force && getCached('accounts') && getCached('status') && getCached('capabilities')) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [accRes, capRes, statusRes] = await Promise.all([
        apiFetch<{ accounts: PublicAccount[] }>('/accounts'),
        apiFetch<CapabilitiesResponse>('/capabilities'),
        apiFetch<MigrationStatusResponse>('/migration/status'),
      ]);
      setCached('accounts', accRes);
      setCached('capabilities', capRes);
      setCached('status', statusRes);
      setAccounts(accRes.accounts);
      setCaps(capRes);
      setStatus(statusRes);

      try {
        const inv = await apiFetch<SnapshotInventory>('/migration/snapshots/latest');
        setCached('inventory', inv);
        setInventory(inv);
        try {
          const prev = await apiFetch<MigrationPreview>('/migration/preview');
          setCached('preview', prev);
          setPreview(prev);
        } catch {
          setPreview(null);
        }
      } catch {
        setInventory(null);
        setPreview(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `${err.message}. Ensure the API server is running on localhost:4000.`
          : 'Failed to reach local API server.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
  }, []);

  const source = accounts.find((a) => a.role === 'SOURCE');
  const destination = accounts.find((a) => a.role === 'DESTINATION');
  const bothConnected = Boolean(source?.isConnected && destination?.isConnected);
  const capsTested = Boolean(caps && caps.summary.supported > 0);
  const hasSnapshot = Boolean(inventory?.snapshot);
  const matchedTracks = preview
    ? preview.tracks.matched +
      preview.tracks.alreadyExists +
      preview.tracks.approved +
      preview.tracks.rejected +
      preview.tracks.unmatched +
      preview.tracks.unavailable +
      preview.tracks.ambiguous
    : 0;
  const hasMatches = Boolean(
    preview && inventory && matchedTracks >= inventory.uniqueTrackCount && inventory.uniqueTrackCount > 0,
  );
  const jobFinished = Boolean(
    status?.job &&
      (status.job.status === 'COMPLETED' || status.job.status === 'PARTIALLY_COMPLETED'),
  );

  const steps: WorkflowStep[] = [
    { num: 1, label: 'Connect', done: bothConnected, href: '/accounts', hint: 'Link SRC & DST' },
    { num: 2, label: 'Capabilities', done: capsTested, href: '/accounts', hint: 'Probe API access' },
    { num: 3, label: 'Scan', done: hasSnapshot, href: '/scanner', hint: 'Snapshot SOURCE' },
    { num: 4, label: 'Match', done: hasMatches, href: '/preview', hint: 'Verify items' },
    { num: 5, label: 'Migrate', done: jobFinished, href: '/progress', hint: 'Run worker' },
    { num: 6, label: 'Report', done: Boolean(jobFinished), href: '/report', hint: 'Verify & export' },
  ];

  const nextStep = steps.find((s) => !s.done) ?? steps[steps.length - 1]!;
  const counts = inventory?.snapshot;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Transfer playlists, Liked Songs, albums, and followed artists safely between two Spotify accounts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/guide"
            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
          >
            User Guide
          </Link>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200"
        >
          {error}
        </div>
      )}

      {/* Guided 6-step workflow stepper */}
      <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
              Migration Pipeline
            </div>
            <p className="mt-0.5 text-sm text-zinc-300">
              {nextStep.done
                ? 'Migration completed — verify counts and export your final report.'
                : `Next recommended step: ${nextStep.num}. ${nextStep.label} (${nextStep.hint}).`}
            </p>
          </div>
          <Link
            href={nextStep.href}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
          >
            {nextStep.done ? 'Open Report' : `Go to ${nextStep.label}`}
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {steps.map((step) => {
            const isNext = !step.done && step.num === nextStep.num;
            return (
              <Link
                key={step.num}
                href={step.href}
                className={`rounded-xl border p-3 transition-colors ${
                  step.done
                    ? 'border-emerald-500/30 bg-emerald-500/5 hover:bg-emerald-500/10'
                    : isNext
                      ? 'border-emerald-400/60 bg-zinc-900 ring-1 ring-emerald-500/30'
                      : 'border-zinc-800 bg-zinc-900/40 hover:bg-zinc-900'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono text-zinc-500">0{step.num}</span>
                  {step.done ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <Circle className={`h-4 w-4 ${isNext ? 'text-emerald-400' : 'text-zinc-700'}`} />
                  )}
                </div>
                <div className="mt-2 text-sm font-semibold text-zinc-100">{step.label}</div>
                <div className="text-[11px] text-zinc-500">{step.hint}</div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Account status cards */}
      {loading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-xl border border-zinc-800 bg-[#121216]" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { label: 'Source Account (Read-only)', account: source },
            { label: 'Destination Account (Target)', account: destination },
          ].map(({ label, account }) => (
            <div
              key={label}
              className="rounded-xl border border-zinc-800 bg-[#121216] p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
                  {label}
                </span>
                <StatusBadge
                  status={account?.isConnected ? 'CONNECTED' : 'DISCONNECTED'}
                />
              </div>
              <div className="mt-3 text-lg font-semibold text-zinc-100">
                {account?.isConnected
                  ? (account.displayName ?? account.spotifyUserId)
                  : 'Not connected'}
              </div>
              <div className="mt-1 text-xs text-zinc-500">
                {account?.isConnected
                  ? `ID: ${account.spotifyUserId}${account.product ? ` · ${account.product}` : ''}`
                  : 'Connect this account on the Accounts page.'}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Inventory counts */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'Playlists', value: counts ? counts.playlistCount : '—', icon: ListMusic },
          { label: 'Liked Tracks', value: counts ? counts.likedTrackCount : '—', icon: Heart },
          { label: 'Saved Albums', value: counts ? counts.savedAlbumCount : '—', icon: Disc3 },
          { label: 'Followed Artists', value: counts ? counts.followedArtistCount : '—', icon: UserPlus },
        ].map(({ label, value, icon: Icon }) => (
          <div
            key={label}
            className="rounded-xl border border-zinc-800 bg-[#121216] p-5"
          >
            <div className="flex items-center justify-between text-zinc-400">
              <span className="text-xs font-medium">{label}</span>
              <Icon className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-zinc-100">
              {value}
            </div>
          </div>
        ))}
      </div>

      {/* Last migration summary */}
      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Activity className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Last Migration</h2>
              <p className="text-xs text-zinc-400">
                {status?.job
                  ? `Job ${status.job.id} · Stage: ${status.job.currentStage ?? 'N/A'}`
                  : 'No migration job has been started yet.'}
              </p>
            </div>
          </div>
          {status?.job && <StatusBadge status={status.job.status} />}
        </div>

        {status?.progress && (
          <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-lg bg-zinc-900/60 p-3">
              <div className="text-zinc-400">Succeeded</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-emerald-300">
                {status.progress.succeededItems}
              </div>
            </div>
            <div className="rounded-lg bg-zinc-900/60 p-3">
              <div className="text-zinc-400">Skipped</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-amber-300">
                {status.progress.skippedItems}
              </div>
            </div>
            <div className="rounded-lg bg-zinc-900/60 p-3">
              <div className="text-zinc-400">Failed</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-rose-300">
                {status.progress.failedItems}
              </div>
            </div>
            <div className="rounded-lg bg-zinc-900/60 p-3">
              <div className="text-zinc-400">Completion</div>
              <div className="mt-1 text-lg font-bold tabular-nums text-zinc-100">
                {status.progress.progressPercent}%
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Privacy strip */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 text-xs text-zinc-400">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <div>
            <span className="font-semibold text-zinc-200">Source Never Modified.</span>{' '}
            Every request to your old Spotify account uses read-only GET calls.
          </div>
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 text-xs text-zinc-400">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <div>
            <span className="font-semibold text-zinc-200">Encrypted Locally.</span>{' '}
            OAuth PKCE tokens are encrypted with AES-256-GCM in SQLite on localhost — zero cloud services.
          </div>
        </div>
      </div>
    </div>
  );
}
