'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Pause,
  Play,
  Square,
} from 'lucide-react';
import { ConfirmModal } from '@/components/ConfirmModal';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { StepGuideStrip } from '@/components/StepGuideStrip';
import { Toast, type ToastMessage } from '@/components/Toast';
import { apiFetch, getCached, invalidateCache, setCached } from '@/lib/api';
import type { MigrationStatusResponse } from '@/types/api';

export default function ProgressPage() {
  const [data, setData] = useState<MigrationStatusResponse | null>(
    () => getCached<MigrationStatusResponse>('status') ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(() => !getCached('status'));
  const [playlistsOpen, setPlaylistsOpen] = useState(true);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [modules, setModules] = useState({
    includePlaylists: true,
    includeLikedTracks: true,
    includeSavedAlbums: true,
    includeFollowedArtists: true,
  });

  const load = async () => {
    try {
      const res = await apiFetch<MigrationStatusResponse>('/migration/status');
      setCached('status', res);
      setData(res);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load migration status.',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!getCached('status')) {
      void load();
    }
  }, []);

  const activeJobStatus = data?.job?.status;
  useEffect(() => {
    // Only poll while a job is actively pending or running.
    if (activeJobStatus !== 'PENDING' && activeJobStatus !== 'RUNNING') {
      return;
    }
    const timer = setInterval(() => {
      if (!document.hidden) {
        void load();
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [activeJobStatus]);

  const act = async (
    endpoint: '/migration/start' | '/migration/pause' | '/migration/resume' | '/migration/cancel',
  ) => {
    setBusy(true);
    try {
      const body =
        endpoint === '/migration/start'
          ? JSON.stringify(modules)
          : JSON.stringify({ jobId: data?.job?.id });
      const res = await apiFetch<MigrationStatusResponse>(endpoint, {
        method: 'POST',
        body,
      });
      setCached('status', res);
      invalidateCache('report', 'preview');
      setData(res);
      const messages = {
        '/migration/start': 'Migration job queued for the background worker.',
        '/migration/pause': 'Migration paused safely at the next batch boundary.',
        '/migration/resume': 'Migration re-queued for resume.',
        '/migration/cancel': 'Migration cancelled.',
      };
      setToast({ kind: 'success', text: messages[endpoint] });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Action failed.',
      });
    } finally {
      setBusy(false);
      setConfirmCancel(false);
    }
  };

  const job = data?.job;
  const progress = data?.progress;
  const canStart =
    !job ||
    job.status === 'COMPLETED' ||
    job.status === 'PARTIALLY_COMPLETED' ||
    job.status === 'FAILED' ||
    job.status === 'CANCELLED';

  const playlistTasks = job ? job.tasks.filter((t) => t.type === 'MIGRATE_PLAYLIST') : [];
  const libraryTasks = job ? job.tasks.filter((t) => t.type !== 'MIGRATE_PLAYLIST') : [];
  const nothingWrittenWarning =
    job &&
    progress &&
    (job.status === 'COMPLETED' || job.status === 'PARTIALLY_COMPLETED') &&
    progress.succeededItems === 0 &&
    progress.skippedItems > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Migration Progress</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Control the SQLite-backed worker and track live per-playlist checkpoints.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {canStart && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('/migration/start')}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              Start Migration
            </button>
          )}
          {job && (job.status === 'RUNNING' || job.status === 'PENDING') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('/migration/pause')}
              className="inline-flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/15 px-4 py-2 text-sm font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <Pause className="h-4 w-4" />
              Pause
            </button>
          )}
          {job && job.status === 'PAUSED' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void act('/migration/resume')}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Play className="h-4 w-4" />
              Resume
            </button>
          )}
          {job && (job.status === 'RUNNING' || job.status === 'PENDING' || job.status === 'PAUSED') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmCancel(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
            >
              <Square className="h-4 w-4" />
              Cancel
            </button>
          )}
        </div>
      </div>

      <StepGuideStrip
        stepLabel="Step 5"
        summary="Background worker writes in safe batches with automatic retry and crash recovery."
        details={[
          'Playlists transfer in batches of 100 URIs (preserving exact order and repeated tracks).',
          'Liked Songs, Saved Albums, and Followed Artists use unified PUT /me/library (max 40 URIs/request).',
          'If the worker restarts mid-migration, orphaned IN_PROGRESS operations reset cleanly without duplicating completed batches.',
        ]}
      />

      {canStart && (
        <section className="rounded-xl border border-zinc-800 bg-[#121216] p-4">
          <div className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Select Modules for Next Run
          </div>
          <div className="flex flex-wrap gap-4 text-xs text-zinc-200">
            {(
              [
                ['includePlaylists', 'Playlists'],
                ['includeLikedTracks', 'Liked Songs'],
                ['includeSavedAlbums', 'Saved Albums'],
                ['includeFollowedArtists', 'Followed Artists'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={modules[key]}
                  onChange={(e) =>
                    setModules((prev) => ({ ...prev, [key]: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-zinc-600 bg-zinc-900 accent-emerald-500"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      {nothingWrittenWarning && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>
            This job finished with <strong>0 succeeded writes</strong> and{' '}
            <strong>{progress.skippedItems.toLocaleString()} skipped items</strong>. Run Matching on{' '}
            <strong>/preview</strong> first, then start a new migration job (existing destination playlists will be reused).
          </span>
        </div>
      )}

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl border border-zinc-800 bg-[#121216]" />
      ) : job && progress ? (
        <>
          <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs text-zinc-500">Job {job.id}</div>
                <div className="mt-0.5 text-base font-semibold text-zinc-100">
                  Stage: {job.currentStage ?? 'Waiting for worker'}
                </div>
              </div>
              <StatusBadge status={job.status} />
            </div>

            <div className="mt-4">
              <div className="mb-1.5 flex justify-between text-xs text-zinc-400">
                <span>Overall Progress</span>
                <span className="tabular-nums font-semibold text-zinc-100">
                  {progress.progressPercent}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={progress.progressPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="h-2.5 overflow-hidden rounded-full bg-zinc-800"
              >
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${progress.progressPercent}%` }}
                />
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              {[
                ['Processed', progress.processedItems, 'text-zinc-100'],
                ['Succeeded', progress.succeededItems, 'text-emerald-300'],
                ['Skipped', progress.skippedItems, 'text-amber-300'],
                ['Failed', progress.failedItems, 'text-rose-300'],
              ].map(([label, val, color]) => (
                <div key={String(label)} className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
                  <div className="text-zinc-400">{label}</div>
                  <div className={`mt-1 text-lg font-bold tabular-nums ${color}`}>{val}</div>
                </div>
              ))}
            </div>
          </section>

          {libraryTasks.length > 0 && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <h2 className="text-sm font-semibold text-zinc-100">Library Tasks</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-800 text-zinc-400">
                    <tr>
                      <th className="py-2 pr-4 font-medium">Module</th>
                      <th className="py-2 pr-4 font-medium">Status</th>
                      <th className="py-2 pr-4 font-medium">Batch</th>
                      <th className="py-2 pr-4 font-medium">Succeeded</th>
                      <th className="py-2 pr-4 font-medium">Skipped</th>
                      <th className="py-2 font-medium">Failed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/70">
                    {libraryTasks.map((task) => (
                      <tr key={task.id}>
                        <td className="py-2.5 pr-4 font-medium text-zinc-100">
                          {task.taskLabel ?? task.type}
                        </td>
                        <td className="py-2.5 pr-4">
                          <StatusBadge status={task.status} />
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-zinc-400">
                          {task.batchCursor ?? '0'}
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-emerald-300">
                          {task.succeededItems}
                        </td>
                        <td className="py-2.5 pr-4 tabular-nums text-amber-300">
                          {task.skippedItems}
                        </td>
                        <td className="py-2.5 tabular-nums text-rose-300">
                          {task.failedItems}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {playlistTasks.length > 0 && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <button
                type="button"
                onClick={() => setPlaylistsOpen((prev) => !prev)}
                className="flex w-full items-center justify-between text-left"
              >
                <h2 className="text-sm font-semibold text-zinc-100">
                  Playlists ({playlistTasks.length})
                </h2>
                {playlistsOpen ? (
                  <ChevronDown className="h-4 w-4 text-zinc-500" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-zinc-500" />
                )}
              </button>

              {playlistsOpen && (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-800 text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Playlist</th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="hidden py-2 pr-4 font-medium sm:table-cell">Batch</th>
                        <th className="py-2 pr-4 font-medium">Succeeded</th>
                        <th className="hidden py-2 pr-4 font-medium sm:table-cell">Skipped</th>
                        <th className="py-2 pr-4 font-medium">Failed</th>
                        <th className="hidden py-2 font-medium md:table-cell">Link</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {playlistTasks.map((task) => {
                        const pct =
                          task.totalItems > 0
                            ? Math.round((task.processedItems / task.totalItems) * 100)
                            : 100;
                        return (
                          <tr key={task.id}>
                            <td className="py-2.5 pr-4">
                              <div className="font-medium text-zinc-100">
                                {task.taskLabel ?? task.type}
                              </div>
                              <div className="mt-1 h-1 w-28 overflow-hidden rounded-full bg-zinc-800">
                                <div
                                  className="h-full rounded-full bg-emerald-500"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </td>
                            <td className="py-2.5 pr-4">
                              <StatusBadge status={task.status} />
                            </td>
                            <td className="hidden py-2.5 pr-4 tabular-nums text-zinc-400 sm:table-cell">
                              {task.batchCursor ?? '0'}
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-emerald-300">
                              {task.succeededItems} / {task.totalItems}
                            </td>
                            <td className="hidden py-2.5 pr-4 tabular-nums text-amber-300 sm:table-cell">
                              {task.skippedItems}
                            </td>
                            <td className="py-2.5 pr-4 tabular-nums text-rose-300">
                              {task.failedItems}
                            </td>
                            <td className="hidden py-2.5 md:table-cell">
                              {task.destinationPlaylistId ? (
                                <a
                                  href={`https://open.spotify.com/playlist/${task.destinationPlaylistId}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                                >
                                  Open
                                  <ExternalLink className="h-3 w-3" />
                                </a>
                              ) : (
                                <span className="text-zinc-600">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {data.recentErrors.length > 0 && (
            <section className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-5">
              <h2 className="text-sm font-semibold text-rose-200">Recent Errors</h2>
              <ul className="mt-3 space-y-2 text-xs text-rose-100/90">
                {data.recentErrors.map((err) => (
                  <li key={err.id} className="rounded-lg border border-rose-500/20 bg-zinc-950/60 p-3">
                    <span className="font-mono text-rose-300">[{err.category}]</span>{' '}
                    {err.endpoint ? `${err.endpoint} — ` : ''}
                    {err.message}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        <EmptyState
          icon={Play}
          title="No migration job yet"
          description="Complete your source scan and run matching on Preview before starting the migration worker."
          ctaLabel="Go to Preview"
          ctaHref="/preview"
        />
      )}

      <ConfirmModal
        open={confirmCancel}
        title="Cancel this migration job?"
        description="Pending tasks will be marked cancelled. Items already written to your destination Spotify account will NOT be deleted."
        confirmLabel="Cancel Job"
        tone="warning"
        busy={busy}
        onCancel={() => setConfirmCancel(false)}
        onConfirm={() => void act('/migration/cancel')}
      />

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
