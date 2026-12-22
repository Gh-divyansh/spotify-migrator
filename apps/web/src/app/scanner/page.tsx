'use client';

import { useEffect, useState } from 'react';
import { FileUp, Radar, Search } from 'lucide-react';
import { EmptyState } from '@/components/EmptyState';
import { StepGuideStrip } from '@/components/StepGuideStrip';
import { Toast, type ToastMessage } from '@/components/Toast';
import { apiFetch, getCached, invalidateCache, setCached } from '@/lib/api';
import type { SnapshotInventory } from '@/types/api';

interface ScanResponse {
  snapshotId: string;
  exportPath: string;
  counts: {
    playlists: number;
    likedTracks: number;
    savedAlbums: number;
    followedArtists: number;
    uniqueTracks: number;
  };
  warnings: Array<{ section: string; referenceId?: string; message: string }>;
}

export default function ScannerPage() {
  const [inventory, setInventory] = useState<SnapshotInventory | null>(
    () => getCached<SnapshotInventory>('inventory') ?? null,
  );
  const [lastScan, setLastScan] = useState<ScanResponse | null>(null);
  const [scanning, setScanning] = useState(false);
  const [loading, setLoading] = useState(() => !getCached('inventory'));
  const [searchQuery, setSearchQuery] = useState('');
  const [dragging, setDragging] = useState(false);
  const [historyMessage, setHistoryMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const loadInventory = async (force = false) => {
    if (!force && getCached('inventory')) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const inv = await apiFetch<SnapshotInventory>('/migration/snapshots/latest');
      setCached('inventory', inv);
      setInventory(inv);
    } catch {
      setInventory(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInventory(false);
  }, []);

  const runScan = async () => {
    setScanning(true);
    try {
      const result = await apiFetch<ScanResponse>('/migration/scan', {
        method: 'POST',
      });
      setLastScan(result);
      invalidateCache('inventory', 'preview');
      setToast({
        kind: 'success',
        text: `Scanned ${result.counts.playlists} playlists and ${result.counts.uniqueTracks} unique tracks.`,
      });
      await loadInventory(true);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Source scan failed.',
      });
    } finally {
      setScanning(false);
    }
  };

  const processHistoryFile = async (file: File) => {
    setHistoryMessage(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) {
        throw new Error('Expected a JSON array from Spotify account-data export.');
      }
      const res = await apiFetch<{
        totalEntries: number;
        uniqueTracks: number;
        reportPath: string;
        notice: string;
      }>('/history/import', {
        method: 'POST',
        body: JSON.stringify({
          entries: parsed,
          label: file.name.replace(/\.json$/i, ''),
        }),
      });
      setHistoryMessage(
        `Parsed ${res.totalEntries.toLocaleString()} plays (${res.uniqueTracks.toLocaleString()} unique tracks). ${res.notice}`,
      );
      setToast({ kind: 'success', text: 'Listening history report generated locally.' });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'History import failed.',
      });
    }
  };

  const playlists = inventory?.playlists ?? [];
  const filteredPlaylists = playlists.filter((pl) =>
    pl.name.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );
  const publicCount = playlists.filter((p) => p.isPublic === true).length;
  const privateCount = playlists.filter((p) => p.isPublic === false).length;
  const collabCount = playlists.filter((p) => p.isCollaborative).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Library Scanner</h1>
          <p className="mt-1 text-sm text-zinc-400">
            Create a normalized read-only snapshot and local JSON backup of your SOURCE account.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runScan()}
          disabled={scanning}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
        >
          <Radar className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
          {scanning ? 'Scanning playlists & library...' : 'Scan Source Account'}
        </button>
      </div>

      <StepGuideStrip
        stepLabel="Step 3"
        summary="Saves playlists, Liked Songs, albums, and followed artists into SQLite + exports/."
        details={[
          'All requests to SOURCE are strictly read-only GET requests.',
          'Tracks appearing in multiple playlists and Liked Songs are deduplicated in TrackSnapshot while preserving exact positions.',
          'Already migrated? Do not re-scan if you want to reuse your existing destination playlist mappings.',
        ]}
      />

      {scanning && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-4 text-xs text-sky-200">
          Paginating playlists, playlist items, Liked Songs, saved albums, and followed artists from Spotify… This can take 10–40 seconds for large libraries.
        </div>
      )}

      {lastScan && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-100">
          <div className="font-semibold">Snapshot {lastScan.snapshotId} completed</div>
          <div className="mt-1 text-emerald-200/80">
            Backup written to: <code className="font-mono">{lastScan.exportPath}</code>
          </div>
          {lastScan.warnings.length > 0 && (
            <ul className="mt-2 list-disc space-y-1 pl-4 text-amber-200">
              {lastScan.warnings.map((w, i) => (
                <li key={i}>
                  [{w.section}] {w.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-zinc-100">Source Library Inventory</h2>
          {inventory && (
            <div className="text-xs text-zinc-400">
              {publicCount} public · {privateCount} private · {collabCount} collaborative
            </div>
          )}
        </div>

        {loading ? (
          <div className="mt-4 h-36 animate-pulse rounded-lg bg-zinc-900/60" />
        ) : inventory ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-5">
              {[
                ['Playlists', inventory.snapshot.playlistCount],
                ['Liked Songs', inventory.snapshot.likedTrackCount],
                ['Saved Albums', inventory.snapshot.savedAlbumCount],
                ['Followed Artists', inventory.snapshot.followedArtistCount],
                ['Unique Tracks', inventory.uniqueTrackCount],
              ].map(([label, val]) => (
                <div
                  key={label}
                  className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-3"
                >
                  <div className="text-xs text-zinc-400">{label}</div>
                  <div className="mt-1 text-xl font-bold tabular-nums">{val}</div>
                </div>
              ))}
            </div>

            <div className="mt-5 flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2">
              <Search className="h-4 w-4 text-zinc-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter playlists by name..."
                className="w-full bg-transparent text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Playlist</th>
                    <th className="py-2 pr-4 font-medium">Items</th>
                    <th className="hidden py-2 pr-4 font-medium sm:table-cell">Visibility</th>
                    <th className="hidden py-2 font-medium md:table-cell">Collaborative</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {filteredPlaylists.map((pl) => (
                    <tr key={pl.id}>
                      <td className="py-2.5 pr-4 font-medium text-zinc-100">{pl.name}</td>
                      <td className="py-2.5 pr-4 tabular-nums text-zinc-300">{pl.totalItems}</td>
                      <td className="hidden py-2.5 pr-4 text-zinc-400 sm:table-cell">
                        {pl.isPublic === true ? 'Public' : pl.isPublic === false ? 'Private' : 'Unknown'}
                      </td>
                      <td className="hidden py-2.5 text-zinc-400 md:table-cell">
                        {pl.isCollaborative ? 'Yes (recreated as private)' : 'No'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="mt-4">
            <EmptyState
              icon={Radar}
              title="No snapshot scanned yet"
              description="Connect your SOURCE Spotify account first, then click Scan Source Account to build a safe read-only backup."
              ctaLabel="Go to Accounts"
              ctaHref="/accounts"
            />
          </div>
        )}
      </section>

      <section className="rounded-xl border border-zinc-800 bg-[#121216] p-5">
        <h2 className="text-base font-semibold text-zinc-100">
          Listening History Export (Local Report Only)
        </h2>
        <p className="mt-0.5 text-xs text-zinc-400">
          Spotify does not allow importing playback history. Drop a downloaded{' '}
          <code className="font-mono text-zinc-300">StreamingHistory*.json</code> or{' '}
          <code className="font-mono text-zinc-300">Streaming_History_Audio_*.json</code> file for a local summary report.
        </p>

        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void processHistoryFile(file);
          }}
          className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed px-6 py-8 text-center transition-colors ${
            dragging
              ? 'border-emerald-400 bg-emerald-500/10'
              : 'border-zinc-700 bg-zinc-900/40 hover:border-zinc-500'
          }`}
        >
          <FileUp className="h-6 w-6 text-emerald-400" />
          <span className="mt-2 text-sm font-medium text-zinc-200">
            Drop JSON file here or click to browse
          </span>
          <span className="mt-0.5 text-xs text-zinc-500">
            Processed locally on 127.0.0.1 · Never uploaded externally
          </span>
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void processHistoryFile(file);
              e.target.value = '';
            }}
            className="sr-only"
          />
        </label>

        {historyMessage && (
          <p className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            {historyMessage}
          </p>
        )}
      </section>

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
