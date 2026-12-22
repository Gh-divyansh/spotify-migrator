'use client';

import { useEffect, useState } from 'react';
import { Download, FileBarChart2, Search, ShieldCheck } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { StepGuideStrip } from '@/components/StepGuideStrip';
import { Toast, type ToastMessage } from '@/components/Toast';
import { apiFetch, getCached, getExportUrl, setCached } from '@/lib/api';
import type { MigrationReportResponse } from '@/types/api';

type ReportTab = 'SUMMARY' | 'TRACKS' | 'ALBUMS' | 'ARTISTS' | 'MISMATCHES' | 'ERRORS';

export default function ReportPage() {
  const [report, setReport] = useState<MigrationReportResponse | null>(
    () => getCached<MigrationReportResponse>('report') ?? null,
  );
  const [tab, setTab] = useState<ReportTab>('SUMMARY');
  const [trackSearch, setTrackSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(() => !getCached('report'));
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const loadReport = async (verify: boolean, force = false) => {
    if (!verify && !force && getCached('report')) {
      setInitialLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<MigrationReportResponse>(
        `/migration/report?verify=${verify ? 'true' : 'false'}`,
      );
      setCached('report', res);
      setReport(res);
      if (verify) {
        setToast({
          kind: 'success',
          text: `Destination verification complete: ${res.verification.status.replace(/_/g, ' ')}.`,
        });
      }
    } catch (err) {
      if (verify) {
        setToast({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Verification failed.',
        });
      }
      setReport(null);
    } finally {
      setLoading(false);
      setInitialLoading(false);
    }
  };

  useEffect(() => {
    void loadReport(false, false);
  }, []);

  const filteredTracks = (report?.missingTracks ?? []).filter((t) => {
    const q = trackSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      t.title.toLowerCase().includes(q) ||
      t.artists.toLowerCase().includes(q) ||
      (t.failureReason ?? '').toLowerCase().includes(q)
    );
  });

  const tabs: Array<{ id: ReportTab; label: string; count?: number }> = report
    ? [
        { id: 'SUMMARY', label: 'Summary' },
        { id: 'MISMATCHES', label: 'Playlist Mismatches', count: report.verification.playlistCountMismatches.length },
        { id: 'TRACKS', label: 'Missing Tracks', count: report.missingTracks.length },
        { id: 'ALBUMS', label: 'Unmatched Albums', count: report.unmatchedAlbums.length },
        { id: 'ARTISTS', label: 'Unmatched Artists', count: report.unmatchedArtists.length },
        { id: 'ERRORS', label: 'Errors', count: report.errors.length },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Migration Report</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Verify destination contents and export structured JSON or CSV reports.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={loading || !report}
            onClick={() => void loadReport(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" />
            {loading ? 'Verifying...' : 'Verify Destination'}
          </button>
          {report && (
            <>
              <a
                href={getExportUrl('csv', report.jobId)}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
              >
                <Download className="h-4 w-4" />
                Export CSV
              </a>
              <a
                href={getExportUrl('json', report.jobId)}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800"
              >
                <Download className="h-4 w-4" />
                Export JSON
              </a>
            </>
          )}
        </div>
      </div>

      <StepGuideStrip
        stepLabel="Step 6"
        summary="Independently reads back your DESTINATION account to confirm counts and flag discrepancies."
        details={[
          'Click Verify Destination to compare every mapped playlist item count against the source snapshot.',
          'Exports are written safely inside reports/ with path-traversal protection and proper CSV escaping.',
        ]}
      />

      {initialLoading ? (
        <div className="h-56 animate-pulse rounded-xl border border-zinc-800 bg-[#121216]" />
      ) : report ? (
        <>
          <div className="flex flex-wrap gap-1.5 border-b border-zinc-800 pb-3">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  tab === item.id
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100'
                }`}
              >
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span className="rounded-full bg-zinc-800 px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-300">
                    {item.count}
                  </span>
                )}
              </button>
            ))}
          </div>

          {tab === 'SUMMARY' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-zinc-100">
                  Verification Summary (Job {report.jobId})
                </div>
                <StatusBadge status={report.verification.status} />
              </div>

              <div className="mt-4 grid gap-3 text-xs sm:grid-cols-4">
                {[
                  ['Succeeded ops', report.counts.succeededCount, 'text-emerald-300'],
                  ['Failed ops', report.counts.failedCount, 'text-rose-300'],
                  ['Skipped ops', report.counts.skippedCount, 'text-amber-300'],
                  ['Duplicates detected', report.counts.duplicatesDetectedCount, 'text-sky-300'],
                  ['Missing tracks', report.counts.missingTracksCount, 'text-zinc-100'],
                  ['Ambiguous matches', report.counts.ambiguousMatchesCount, 'text-amber-300'],
                  ['Unmatched albums', report.counts.unmatchedAlbumsCount, 'text-zinc-100'],
                  ['Unmatched artists', report.counts.unmatchedArtistsCount, 'text-zinc-100'],
                ].map(([label, val, color]) => (
                  <div key={String(label)} className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3">
                    <div className="text-zinc-400">{label}</div>
                    <div className={`mt-1 text-lg font-bold tabular-nums ${color}`}>{val}</div>
                  </div>
                ))}
              </div>

              {report.verification.destinationCounts && (
                <div className="mt-5 rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-xs">
                  <div className="mb-2 font-semibold text-zinc-200">
                    Verified Destination Account Counts
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div>
                      <span className="text-zinc-500">Playlists:</span>{' '}
                      <span className="font-semibold tabular-nums">
                        {report.verification.destinationCounts.playlists}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-500">Liked Songs:</span>{' '}
                      <span className="font-semibold tabular-nums">
                        {report.verification.destinationCounts.likedTracks}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-500">Saved Albums:</span>{' '}
                      <span className="font-semibold tabular-nums">
                        {report.verification.destinationCounts.savedAlbums}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-500">Followed Artists:</span>{' '}
                      <span className="font-semibold tabular-nums">
                        {report.verification.destinationCounts.followedArtists}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {report.verification.notes.length > 0 && (
                <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-amber-200">
                  {report.verification.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {tab === 'MISMATCHES' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              {report.verification.playlistCountMismatches.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-800 text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Playlist</th>
                        <th className="py-2 pr-4 font-medium">Expected</th>
                        <th className="py-2 font-medium">Actual</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {report.verification.playlistCountMismatches.map((m) => (
                        <tr key={m.destinationPlaylistId}>
                          <td className="py-2.5 pr-4 font-medium text-zinc-100">{m.name}</td>
                          <td className="py-2.5 pr-4 tabular-nums text-zinc-300">{m.expectedItems}</td>
                          <td className="py-2.5 tabular-nums text-amber-300">{m.actualItems}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-zinc-500">
                  {report.verification.status === 'NOT_VERIFIED'
                    ? 'Click “Verify Destination” above to check playlist item counts.'
                    : 'Zero playlist item-count mismatches found.'}
                </p>
              )}
            </section>
          )}

          {tab === 'TRACKS' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              <div className="mb-4 flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
                <Search className="h-4 w-4 text-zinc-500" />
                <input
                  type="text"
                  value={trackSearch}
                  onChange={(e) => setTrackSearch(e.target.value)}
                  placeholder="Search missing tracks, artists, or failure reason..."
                  className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
                />
              </div>
              {filteredTracks.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-800 text-zinc-400">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Track</th>
                        <th className="py-2 pr-4 font-medium">Artists</th>
                        <th className="py-2 pr-4 font-medium">Status</th>
                        <th className="py-2 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {filteredTracks.map((t, idx) => (
                        <tr key={idx}>
                          <td className="py-2 pr-4 text-zinc-100">{t.title}</td>
                          <td className="py-2 pr-4 text-zinc-400">{t.artists}</td>
                          <td className="py-2 pr-4">
                            <StatusBadge status={t.status} />
                          </td>
                          <td className="py-2 text-zinc-400">{t.failureReason ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-zinc-500">No missing tracks match this filter.</p>
              )}
            </section>
          )}

          {tab === 'ALBUMS' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              {report.unmatchedAlbums.length > 0 ? (
                <ul className="divide-y divide-zinc-800 text-xs">
                  {report.unmatchedAlbums.map((a, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2 py-2.5">
                      <div>
                        <div className="font-medium text-zinc-100">{a.name}</div>
                        <div className="text-zinc-400">{a.artists}</div>
                      </div>
                      <StatusBadge status={a.matchStatus} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-zinc-500">All albums matched cleanly.</p>
              )}
            </section>
          )}

          {tab === 'ARTISTS' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              {report.unmatchedArtists.length > 0 ? (
                <ul className="divide-y divide-zinc-800 text-xs">
                  {report.unmatchedArtists.map((a, idx) => (
                    <li key={idx} className="flex items-center justify-between gap-2 py-2.5">
                      <span className="font-medium text-zinc-100">{a.name}</span>
                      <StatusBadge status={a.matchStatus} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-zinc-500">All artists matched cleanly.</p>
              )}
            </section>
          )}

          {tab === 'ERRORS' && (
            <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
              {report.errors.length > 0 ? (
                <ul className="space-y-2 text-xs">
                  {report.errors.map((e, idx) => (
                    <li
                      key={idx}
                      className="rounded-lg border border-rose-500/20 bg-zinc-950/60 p-3 text-zinc-200"
                    >
                      <span className="font-mono text-rose-300">
                        [{e.category}
                        {e.httpStatus ? ` ${e.httpStatus}` : ''}]
                      </span>{' '}
                      {e.endpoint ? `${e.endpoint} — ` : ''}
                      {e.message}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-zinc-500">Zero errors recorded for this migration job.</p>
              )}
            </section>
          )}
        </>
      ) : (
        <EmptyState
          icon={FileBarChart2}
          title="No migration report yet"
          description="Run a migration job on the Progress page to generate a verifiable report and CSV/JSON exports."
          ctaLabel="Go to Progress"
          ctaHref="/progress"
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
