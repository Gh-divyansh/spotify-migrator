export type TrackMatchMethod =
  | 'EXACT_ID'
  | 'EXACT_ISRC'
  | 'EXACT_TITLE_ARTIST'
  | 'NORMALIZED_TITLE_ARTIST'
  | 'TITLE_ARTIST_DURATION'
  | 'ALBUM_ASSISTED'
  | 'MANUAL'
  | 'NONE';

export type MatchResultStatus =
  | 'MATCHED'
  | 'AMBIGUOUS'
  | 'UNMATCHED'
  | 'UNAVAILABLE'
  | 'ALREADY_EXISTS';

export interface TrackMatchCandidate {
  id: string;
  uri?: string | null;
  isrc?: string | null;
  title: string;
  artists: string[];
  albumName?: string | null;
  durationMs?: number | null;
  explicit?: boolean | null;
}

export interface SourceTrackInput {
  id?: string | null;
  isrc?: string | null;
  title: string;
  artists: string[];
  albumName?: string | null;
  durationMs?: number | null;
  explicit?: boolean | null;
  isLocal?: boolean;
  isUnavailable?: boolean;
}

export interface ScoredCandidate<T> {
  candidate: T;
  method: TrackMatchMethod;
  confidence: number;
  notes: string[];
}

export interface TrackMatchOutput {
  status: MatchResultStatus;
  method: TrackMatchMethod;
  confidenceScore: number;
  destination: TrackMatchCandidate | null;
  candidates: Array<ScoredCandidate<TrackMatchCandidate>>;
  failureReason: string | null;
}

export interface AlbumMatchCandidate {
  id: string;
  uri?: string | null;
  upc?: string | null;
  name: string;
  artists: string[];
  releaseDate?: string | null;
  totalTracks?: number | null;
}

export interface AlbumMatchOutput {
  status: MatchResultStatus;
  confidenceScore: number;
  destination: AlbumMatchCandidate | null;
  candidates: Array<{ candidate: AlbumMatchCandidate; confidence: number; reason: string }>;
  failureReason: string | null;
}

export interface ArtistMatchCandidate {
  id: string;
  uri?: string | null;
  name: string;
}

export interface ArtistMatchOutput {
  status: MatchResultStatus;
  confidenceScore: number;
  destination: ArtistMatchCandidate | null;
  candidates: Array<{ candidate: ArtistMatchCandidate; confidence: number; reason: string }>;
  failureReason: string | null;
}

const MATCH_ACCEPT_THRESHOLD = 0.78;
const AMBIGUITY_MARGIN = 0.04;

export interface VersionFlags {
  live: boolean;
  acoustic: boolean;
  remix: boolean;
  instrumental: boolean;
  karaoke: boolean;
  demo: boolean;
  remaster: boolean;
}

export function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripFeaturedArtists(title: string): string {
  return title
    .replace(/\s*[([][^)\]]*\b(?:feat\.?|ft\.?|featuring)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s+\b(?:feat\.?|ft\.?|featuring)\b.+$/gi, '')
    .trim();
}

export function extractVersionFlags(title: string): VersionFlags {
  const lower = title.toLowerCase();
  return {
    live: /\blive\b/.test(lower),
    acoustic: /\bacoustic\b/.test(lower),
    remix: /\bremix\b/.test(lower),
    instrumental: /\binstrumental\b/.test(lower),
    karaoke: /\bkaraoke\b/.test(lower),
    demo: /\bdemo\b/.test(lower),
    remaster: /\bremaster(?:ed)?\b/.test(lower),
  };
}

export function normalizeTitle(title: string): string {
  const withoutFeat = stripFeaturedArtists(title);
  const withoutRemaster = withoutFeat
    .replace(
      /\s*[-–—]\s*(?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?\s*$/i,
      '',
    )
    .replace(
      /\s*[([](?:\d{4}\s+)?(?:digital\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?[)\]]/gi,
      '',
    );
  return normalizeText(withoutRemaster);
}

function hasRecordingMismatch(a: VersionFlags, b: VersionFlags): string | null {
  const criticalKeys: Array<Exclude<keyof VersionFlags, 'remaster'>> = [
    'live',
    'acoustic',
    'remix',
    'instrumental',
    'karaoke',
    'demo',
  ];
  for (const key of criticalKeys) {
    if (a[key] !== b[key]) {
      return `Recording variant mismatch (${key})`;
    }
  }
  return null;
}

function scoreTrackCandidate(
  source: SourceTrackInput,
  candidate: TrackMatchCandidate,
): ScoredCandidate<TrackMatchCandidate> | null {
  const notes: string[] = [];

  if (source.id && candidate.id === source.id) {
    return { candidate, method: 'EXACT_ID', confidence: 1.0, notes: ['Exact Spotify track ID'] };
  }

  if (
    source.isrc &&
    candidate.isrc &&
    source.isrc.trim().toLowerCase() === candidate.isrc.trim().toLowerCase()
  ) {
    return { candidate, method: 'EXACT_ISRC', confidence: 0.99, notes: ['Exact ISRC match'] };
  }

  const srcPrimaryArtist = source.artists[0] ?? '';
  const candPrimaryArtist = candidate.artists[0] ?? '';
  const srcArtistNorm = normalizeText(srcPrimaryArtist);
  const candArtistNorm = normalizeText(candPrimaryArtist);

  if (!srcArtistNorm || !candArtistNorm || srcArtistNorm !== candArtistNorm) {
    return null;
  }

  const srcFlags = extractVersionFlags(source.title);
  const candFlags = extractVersionFlags(candidate.title);
  const recordingMismatch = hasRecordingMismatch(srcFlags, candFlags);
  if (recordingMismatch) {
    return null;
  }

  const srcTitleExact = source.title.trim().toLowerCase();
  const candTitleExact = candidate.title.trim().toLowerCase();
  const srcTitleNorm = normalizeTitle(source.title);
  const candTitleNorm = normalizeTitle(candidate.title);

  if (!srcTitleNorm || srcTitleNorm !== candTitleNorm) {
    return null;
  }

  const explicitMismatch =
    typeof source.explicit === 'boolean' &&
    typeof candidate.explicit === 'boolean' &&
    source.explicit !== candidate.explicit;
  if (explicitMismatch) {
    notes.push('Explicit/clean flag differs');
  }

  let durationDeltaMs: number | null = null;
  if (
    typeof source.durationMs === 'number' &&
    typeof candidate.durationMs === 'number'
  ) {
    durationDeltaMs = Math.abs(source.durationMs - candidate.durationMs);
    if (durationDeltaMs > 8_000) {
      return null;
    }
  }

  const albumMatches =
    Boolean(source.albumName) &&
    Boolean(candidate.albumName) &&
    normalizeText(source.albumName!) === normalizeText(candidate.albumName!);

  let method: TrackMatchMethod;
  let confidence: number;

  if (
    srcTitleExact === candTitleExact &&
    srcPrimaryArtist.trim().toLowerCase() === candPrimaryArtist.trim().toLowerCase()
  ) {
    method = 'EXACT_TITLE_ARTIST';
    confidence = 0.95;
    notes.push('Exact title and primary artist');
  } else if (durationDeltaMs !== null && durationDeltaMs <= 2_500) {
    method = 'TITLE_ARTIST_DURATION';
    confidence = albumMatches ? 0.92 : 0.89;
    notes.push(`Normalized match with duration delta ${durationDeltaMs}ms`);
  } else if (albumMatches) {
    method = 'ALBUM_ASSISTED';
    confidence = 0.86;
    notes.push('Normalized title/artist with matching album');
  } else {
    method = 'NORMALIZED_TITLE_ARTIST';
    confidence = 0.84;
    notes.push('Normalized title and primary artist');
  }

  if (srcFlags.remaster !== candFlags.remaster) {
    confidence -= 0.02;
    notes.push('Remaster label differs');
  }

  if (durationDeltaMs !== null && durationDeltaMs > 2_500) {
    confidence -= 0.05;
    notes.push(`Duration differs by ${durationDeltaMs}ms`);
  }

  if (explicitMismatch) {
    confidence = Math.min(confidence, 0.74);
  }

  return {
    candidate,
    method,
    confidence: Math.max(0, Math.min(1, Number(confidence.toFixed(3)))),
    notes,
  };
}

export function matchTrack(
  source: SourceTrackInput,
  candidates: readonly TrackMatchCandidate[],
): TrackMatchOutput {
  if (source.isUnavailable || source.isLocal) {
    return {
      status: 'UNAVAILABLE',
      method: 'NONE',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: source.isLocal
        ? 'Local track cannot be migrated via Spotify Web API.'
        : 'Source track is unavailable or removed.',
    };
  }

  if (candidates.length === 0) {
    return {
      status: 'UNMATCHED',
      method: 'NONE',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: 'No catalog candidates returned.',
    };
  }

  const scored = candidates
    .map((candidate) => scoreTrackCandidate(source, candidate))
    .filter((item): item is ScoredCandidate<TrackMatchCandidate> => item !== null)
    .sort((a, b) => b.confidence - a.confidence);

  const top = scored[0];
  if (!top) {
    return {
      status: 'UNMATCHED',
      method: 'NONE',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: 'No candidate passed conservative recording and artist checks.',
    };
  }

  if (top.method === 'EXACT_ID' || top.method === 'EXACT_ISRC') {
    return {
      status: 'MATCHED',
      method: top.method,
      confidenceScore: top.confidence,
      destination: top.candidate,
      candidates: scored.slice(0, 5),
      failureReason: null,
    };
  }

  if (top.confidence < MATCH_ACCEPT_THRESHOLD) {
    const isExplicitConflict = top.notes.some((note) =>
      note.includes('Explicit/clean'),
    );
    return {
      status: isExplicitConflict ? 'AMBIGUOUS' : 'UNMATCHED',
      method: top.method,
      confidenceScore: top.confidence,
      destination: isExplicitConflict ? top.candidate : null,
      candidates: scored.slice(0, 5),
      failureReason: isExplicitConflict
        ? 'Explicit/clean version differs; user review required.'
        : `Best candidate confidence (${top.confidence}) is below conservative threshold (${MATCH_ACCEPT_THRESHOLD}).`,
    };
  }

  const runnerUp = scored[1];
  if (
    runnerUp &&
    runnerUp.candidate.id !== top.candidate.id &&
    top.confidence - runnerUp.confidence <= AMBIGUITY_MARGIN
  ) {
    return {
      status: 'AMBIGUOUS',
      method: top.method,
      confidenceScore: top.confidence,
      destination: top.candidate,
      candidates: scored.slice(0, 5),
      failureReason: 'Multiple close candidates found; user review required.',
    };
  }

  return {
    status: 'MATCHED',
    method: top.method,
    confidenceScore: top.confidence,
    destination: top.candidate,
    candidates: scored.slice(0, 5),
    failureReason: null,
  };
}

export function matchAlbum(
  source: AlbumMatchCandidate,
  candidates: readonly AlbumMatchCandidate[],
): AlbumMatchOutput {
  const scored: Array<{
    candidate: AlbumMatchCandidate;
    confidence: number;
    reason: string;
  }> = [];

  const srcName = normalizeText(source.name);
  const srcArtist = normalizeText(source.artists[0] ?? '');

  for (const candidate of candidates) {
    if (source.id && candidate.id === source.id) {
      return {
        status: 'MATCHED',
        confidenceScore: 1.0,
        destination: candidate,
        candidates: [{ candidate, confidence: 1.0, reason: 'Exact Spotify album ID' }],
        failureReason: null,
      };
    }

    if (
      source.upc &&
      candidate.upc &&
      source.upc.trim().toLowerCase() === candidate.upc.trim().toLowerCase()
    ) {
      return {
        status: 'MATCHED',
        confidenceScore: 0.99,
        destination: candidate,
        candidates: [{ candidate, confidence: 0.99, reason: 'Exact UPC match' }],
        failureReason: null,
      };
    }

    const candName = normalizeText(candidate.name);
    const candArtist = normalizeText(candidate.artists[0] ?? '');
    if (!srcName || !srcArtist || srcName !== candName || srcArtist !== candArtist) {
      continue;
    }

    let confidence = 0.88;
    const reasons = ['Normalized album name and primary artist'];
    if (
      source.releaseDate &&
      candidate.releaseDate &&
      source.releaseDate.slice(0, 4) === candidate.releaseDate.slice(0, 4)
    ) {
      confidence += 0.04;
      reasons.push('Matching release year');
    }
    if (
      typeof source.totalTracks === 'number' &&
      typeof candidate.totalTracks === 'number' &&
      source.totalTracks === candidate.totalTracks
    ) {
      confidence += 0.03;
      reasons.push('Matching track count');
    }
    scored.push({
      candidate,
      confidence: Math.min(0.96, Number(confidence.toFixed(3))),
      reason: reasons.join('; '),
    });
  }

  scored.sort((a, b) => b.confidence - a.confidence);
  const top = scored[0];
  if (!top) {
    return {
      status: 'UNMATCHED',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: 'No matching album found.',
    };
  }

  const runnerUp = scored[1];
  if (runnerUp && top.confidence - runnerUp.confidence <= AMBIGUITY_MARGIN) {
    return {
      status: 'AMBIGUOUS',
      confidenceScore: top.confidence,
      destination: top.candidate,
      candidates: scored.slice(0, 5),
      failureReason: 'Multiple matching albums found; user review required.',
    };
  }

  return {
    status: 'MATCHED',
    confidenceScore: top.confidence,
    destination: top.candidate,
    candidates: scored.slice(0, 5),
    failureReason: null,
  };
}

export function matchArtist(
  source: ArtistMatchCandidate,
  candidates: readonly ArtistMatchCandidate[],
): ArtistMatchOutput {
  for (const candidate of candidates) {
    if (source.id && candidate.id === source.id) {
      return {
        status: 'MATCHED',
        confidenceScore: 1.0,
        destination: candidate,
        candidates: [{ candidate, confidence: 1.0, reason: 'Exact Spotify artist ID' }],
        failureReason: null,
      };
    }
  }

  const srcName = normalizeText(source.name);
  if (!srcName) {
    return {
      status: 'UNMATCHED',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: 'Source artist name is empty.',
    };
  }

  const exactNameMatches = candidates
    .filter((candidate) => normalizeText(candidate.name) === srcName)
    .map((candidate) => ({
      candidate,
      confidence: 0.9,
      reason: 'Exact normalized artist name',
    }));

  if (exactNameMatches.length === 0) {
    return {
      status: 'UNMATCHED',
      confidenceScore: 0,
      destination: null,
      candidates: [],
      failureReason: 'No exact artist name match found.',
    };
  }

  if (exactNameMatches.length > 1) {
    return {
      status: 'AMBIGUOUS',
      confidenceScore: 0.7,
      destination: exactNameMatches[0]!.candidate,
      candidates: exactNameMatches.slice(0, 5),
      failureReason: 'Multiple artists share this name; user review required before following.',
    };
  }

  return {
    status: 'MATCHED',
    confidenceScore: exactNameMatches[0]!.confidence,
    destination: exactNameMatches[0]!.candidate,
    candidates: exactNameMatches,
    failureReason: null,
  };
}
