'use client';

import { useEffect, useState } from 'react';
import { Check, GitCompareArrows, X } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { StepGuideStrip } from '@/components/StepGuideStrip';
import { Toast, type ToastMessage } from '@/components/Toast';
import { apiFetch, getCached, setCached } from '@/lib/api';
import type { MigrationPreview } from '@/types/api';

function parseArtists(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.join(', ') : raw;
  } catch {
    return raw;
  }
}

export default function PreviewPage() {
  const [preview, setPreview] = useState<MigrationPreview | null>(
    () => getCached<MigrationPreview>('preview') ?? null,
  );
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(() => !getCached('preview'));
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const loadPreview = async (force = false) => {
    if (!force && getCached('preview')) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await apiFetch<MigrationPreview>('/migration/preview');
      setCached('preview', data);
      setPreview(data);
    } catch {
      setPreview(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPreview(false);
  }, []);

  const runMatch = async () => {
    setRunning(true);
    try {
      const data = await apiFetch<MigrationPreview>('/migration/match', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setCached('preview', data);
      setPreview(data);
      setToast({
        kind: 'success',
        text: `Matching complete: ${data.tracks.newItems} ready to transfer, ${data.tracks.alreadyExists} already exist.`,
      });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Matching failed.',
      });
    } finally {
      setRunning(false);
    }
  };

  const review = async (
    matchId: string,
    status: 'APPROVED' | 'REJECTED',
    destinationSpotifyTrackId?: string | null,
  ) => {
    try {
      await apiFetch(`/migration/matches/${matchId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          status,
          ...(status === 'APPROVED' && destinationSpotifyTrackId
            ? { destinationSpotifyTrackId }
            : {}),
        }),
      });
      setToast({
        kind: 'success',
        text: status === 'APPROVED' ? 'Match approved.' : 'Match rejected.',
      });
      await loadPreview(true);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Review update failed.',
      });
    }
  };

  const totalAccounted = preview
    ? preview.tracks.newItems +
      preview.tracks.alreadyExists +
      preview.tracks.ambiguous +
      preview.tracks.unmatched +
      preview.tracks.unavailable +
      preview.tracks.rejected
    : 0;
  const readyPercent =
    preview && preview.sourceCounts.uniqueTracks > 0
      ? Math.round(
          ((preview.tracks.newItems + preview.tracks.alreadyExists) /
            preview.sourceCounts.uniqueTracks) *
            100,
        )
      : 0;
  const pendingMatchCount = preview
    ? Math.max(0, preview.sourceCounts.uniqueTracks - totalAccounted)
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Migration Preview</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Verify source vs destination counts, run matching, and review ambiguous tracks before migrating.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runMatch()}
          disabled={running || !preview}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          <GitCompareArrows className={`h-4 w-4 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Matching...' : 'Run Matching'}
        </button>
      </div>

      <StepGuideStrip
        stepLabel="Step 4"
        summary="Global Spotify IDs match instantaneously; search fallback runs only when an ID is missing."
        details={[
          'Already-saved items in DESTINATION are marked ALREADY_EXISTS and skipped safely.',
          'Ambiguous matches (explicit/clean disagreements, close ties, duplicate artist names) wait for your review.',
          'Migration cannot start while unmatched pending tracks remain, preventing silent empty playlists.',
        ]}
      />

      {loading ? (
        <div className="h-56 animate-pulse rounded-xl border border-zinc-800 bg-[#121216]" />
      ) : preview ? (
        <>
          <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-zinc-100">Transfer Readiness</div>
              <span className="text-sm font-bold tabular-nums text-emerald-400">
                {readyPercent}% ready
              </span>
            </div>
            <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full rounded-full bg-emerald-500 transition-all"
                style={{ width: `${readyPercent}%` }}
              />
            </div>
            {pendingMatchCount > 0 && (
              <p className="mt-2 text-xs text-amber-300">
                {pendingMatchCount.toLocaleString()} unique track(s) have not been matched yet — click &ldquo;Run Matching&rdquo; before starting migration.
              </p>
            )}
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <h2 className="text-sm font-semibold text-zinc-200">
                Source vs Destination Counts
              </h2>
              <div className="mt-4 grid grid-cols-3 gap-2 text-xs">
                <div className="text-zinc-500">Category</div>
                <div className="text-right text-zinc-500">Source</div>
                <div className="text-right text-zinc-500">Destination</div>
                {[
                  ['Playlists', preview.sourceCounts.playlists, preview.destinationCounts?.playlists ?? '—'],
                  ['Liked Songs', preview.sourceCounts.likedTracks, preview.destinationCounts?.likedTracks ?? '—'],
                  ['Saved Albums', preview.sourceCounts.savedAlbums, preview.destinationCounts?.savedAlbums ?? '—'],
                  ['Followed Artists', preview.sourceCounts.followedArtists, preview.destinationCounts?.followedArtists ?? '—'],
                ].map(([label, src, dst]) => (
                  <div key={String(label)} className="contents">
                    <div className="border-t border-zinc-800/70 py-2 text-zinc-200">{label}</div>
                    <div className="border-t border-zinc-800/70 py-2 text-right tabular-nums">{src}</div>
                    <div className="border-t border-zinc-800/70 py-2 text-right tabular-nums text-zinc-400">{dst}</div>
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <h2 className="text-sm font-semibold text-zinc-200">Track Match Breakdown</h2>
              <div className="mt-4 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                {[
                  ['New items', preview.tracks.newItems, 'text-emerald-300'],
                  ['Already exist', preview.tracks.alreadyExists, 'text-sky-300'],
                  ['Ambiguous', preview.tracks.ambiguous, 'text-amber-300'],
                  ['Unmatched', preview.tracks.unmatched, 'text-rose-300'],
                  ['Unavailable', preview.tracks.unavailable, 'text-zinc-300'],
                  ['Rejected', preview.tracks.rejected, 'text-zinc-400'],
                ].map(([label, val, color]) => (
                  <div key={String(label)} className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
                    <div className="text-zinc-400">{label}</div>
                    <div className={`mt-1 text-lg font-bold tabular-nums ${color}`}>{val}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
            <h2 className="text-base font-semibold text-zinc-100">
              Ambiguous Matches ({preview.ambiguousSamples.length} shown)
            </h2>
            {preview.ambiguousSamples.length > 0 ? (
              <div className="mt-4 space-y-3">
                {preview.ambiguousSamples.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 text-xs"
                  >
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                          Source Track
                        </div>
                        <div className="mt-1 font-semibold text-zinc-100">
                          {item.sourceTrackSnapshot.title}
                        </div>
                        <div className="text-zinc-400">
                          {parseArtists(item.sourceTrackSnapshot.artistNamesJson)}
                        </div>
                        {item.sourceTrackSnapshot.durationMs && (
                          <div className="mt-1 text-zinc-500">
                            {Math.round(item.sourceTrackSnapshot.durationMs / 1000)}s
                            {item.sourceTrackSnapshot.explicit === true ? ' · Explicit' : ''}
                          </div>
                        )}
                      </div>
                      <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 p-3">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                            Candidate ({Math.round(item.confidenceScore * 100)}%)
                          </span>
                          <StatusBadge status={item.status} />
                        </div>
                        <div className="mt-1 font-semibold text-zinc-100">
                          {item.destinationTitle ?? 'No candidate'}
                        </div>
                        <div className="text-zinc-400">{item.destinationArtists ?? '—'}</div>
                        <div className="mt-1 text-zinc-500">Method: {item.matchMethod}</div>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-amber-300/90">
                        {item.failureReason ?? 'Manual confirmation requested.'}
                      </span>
                      <div className="flex gap-2">
                        {item.destinationSpotifyTrackId && (
                          <button
                            type="button"
                            onClick={() =>
                              void review(item.id, 'APPROVED', item.destinationSpotifyTrackId)
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/20 px-3 py-1.5 font-medium text-emerald-300 hover:bg-emerald-500/30"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Approve
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void review(item.id, 'REJECTED')}
                          className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-3 py-1.5 font-medium text-rose-300 hover:bg-rose-500/30"
                        >
                          <X className="h-3.5 w-3.5" />
                          Reject
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-zinc-500">No ambiguous matches awaiting review.</p>
            )}
          </section>

          <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
            <h2 className="text-sm font-semibold text-zinc-200">Unsupported Operations</h2>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-zinc-400">
              {preview.unsupportedOperations.map((op) => (
                <li key={op}>{op}</li>
              ))}
            </ul>
          </section>
        </>
      ) : (
        <EmptyState
          icon={GitCompareArrows}
          title="No source snapshot available"
          description="Scan your SOURCE Spotify account before generating a migration preview."
          ctaLabel="Go to Scanner"
          ctaHref="/scanner"
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
