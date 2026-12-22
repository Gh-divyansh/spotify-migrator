import { z } from 'zod';
import { writeJsonSafely } from './safe-path.js';

const basicHistoryEntrySchema = z.object({
  endTime: z.string(),
  artistName: z.string(),
  trackName: z.string(),
  msPlayed: z.number().nonnegative(),
});

const extendedHistoryEntrySchema = z.object({
  ts: z.string(),
  ms_played: z.number().nonnegative(),
  master_metadata_track_name: z.string().nullable().optional(),
  master_metadata_album_artist_name: z.string().nullable().optional(),
  spotify_track_uri: z.string().nullable().optional(),
});

export const historyExportSchema = z.object({
  entries: z
    .array(z.union([extendedHistoryEntrySchema, basicHistoryEntrySchema]))
    .min(1)
    .max(200_000),
  label: z.string().max(64).optional(),
});

export interface HistoryImportReport {
  importedIntoSpotify: false;
  notice: string;
  totalEntries: number;
  totalListeningMs: number;
  uniqueTracks: number;
  earliestTimestamp: string | null;
  latestTimestamp: string | null;
  topArtists: Array<{ artistName: string; plays: number; msPlayed: number }>;
  reportPath: string;
}

export function importListeningHistoryExport(
  reportsDir: string,
  payload: z.infer<typeof historyExportSchema>,
): HistoryImportReport {
  let totalListeningMs = 0;
  let earliest: string | null = null;
  let latest: string | null = null;
  const uniqueTracks = new Set<string>();
  const artistStats = new Map<string, { plays: number; msPlayed: number }>();

  for (const entry of payload.entries) {
    const isExtended = 'ts' in entry;
    const timestamp = isExtended ? entry.ts : entry.endTime;
    const msPlayed = isExtended ? entry.ms_played : entry.msPlayed;
    const trackName = isExtended
      ? (entry.master_metadata_track_name ?? 'Unknown track')
      : entry.trackName;
    const artistName = isExtended
      ? (entry.master_metadata_album_artist_name ?? 'Unknown artist')
      : entry.artistName;

    totalListeningMs += msPlayed;
    uniqueTracks.add(`${artistName.toLowerCase()}::${trackName.toLowerCase()}`);

    const current = artistStats.get(artistName) ?? { plays: 0, msPlayed: 0 };
    current.plays += 1;
    current.msPlayed += msPlayed;
    artistStats.set(artistName, current);

    if (!earliest || timestamp < earliest) earliest = timestamp;
    if (!latest || timestamp > latest) latest = timestamp;
  }

  const topArtists = Array.from(artistStats.entries())
    .map(([artistName, stats]) => ({ artistName, ...stats }))
    .sort((a, b) => b.msPlayed - a.msPlayed)
    .slice(0, 20);

  const safeSuffix = (payload.label ?? 'export').replace(/[^a-zA-Z0-9_-]/g, '_');
  const filename = `listening-history-${safeSuffix}-${Date.now()}.json`;

  const summary = {
    importedIntoSpotify: false as const,
    notice:
      'Local archival report only. Spotify does not support importing listening history into an account.',
    totalEntries: payload.entries.length,
    totalListeningMs,
    uniqueTracks: uniqueTracks.size,
    earliestTimestamp: earliest,
    latestTimestamp: latest,
    topArtists,
    generatedAt: new Date().toISOString(),
  };

  const reportPath = writeJsonSafely(reportsDir, filename, summary);
  return {
    ...summary,
    reportPath,
  };
}
