export type AccountRole = 'SOURCE' | 'DESTINATION';

export interface PublicAccount {
  id: string;
  role: AccountRole;
  spotifyUserId: string;
  displayName: string | null;
  country: string | null;
  product: string | null;
  profileImageUrl: string | null;
  externalUrl: string | null;
  isConnected: boolean;
  lastVerifiedAt: string | null;
  hasCredential: boolean;
  tokenExpiresAt: string | null;
  grantedScope: string | null;
}

export interface ApiCapabilityRow {
  id: string;
  accountRole: AccountRole;
  capabilityKey: string;
  endpoint: string;
  httpMethod: string;
  requiredScope: string | null;
  status: string;
  httpStatus: number | null;
  details: string | null;
  testedAt: string | null;
}

export interface CapabilitiesResponse {
  capabilities: ApiCapabilityRow[];
  summary: {
    total: number;
    supported: number;
    unsupported: number;
    permissionDenied: number;
    restrictedByTier: number;
    notYetTested: number;
    temporarilyUnavailable: number;
  };
}

export interface SnapshotInventory {
  snapshot: {
    id: string;
    status: string;
    playlistCount: number;
    likedTrackCount: number;
    savedAlbumCount: number;
    followedArtistCount: number;
    exportPath: string | null;
    errorMessage: string | null;
    completedAt: string | null;
  };
  uniqueTrackCount: number;
  playlists: Array<{
    id: string;
    spotifyPlaylistId: string;
    name: string;
    description: string | null;
    isPublic: boolean | null;
    isCollaborative: boolean;
    ownerDisplayName: string | null;
    isOwnedByAccount: boolean;
    totalItems: number;
    destinationPlaylistId: string | null;
  }>;
}

export interface AmbiguousMatchItem {
  id: string;
  sourceSpotifyTrackId: string | null;
  destinationSpotifyTrackId: string | null;
  destinationTrackUri: string | null;
  destinationTitle: string | null;
  destinationArtists: string | null;
  matchMethod: string;
  confidenceScore: number;
  status: string;
  failureReason: string | null;
  sourceTrackSnapshot: {
    title: string;
    artistNamesJson: string;
    albumName: string | null;
    durationMs: number | null;
    isrc: string | null;
    explicit: boolean | null;
  };
}

export interface MigrationPreview {
  snapshotId: string;
  sourceCounts: {
    playlists: number;
    likedTracks: number;
    savedAlbums: number;
    followedArtists: number;
    uniqueTracks: number;
  };
  destinationCounts: {
    playlists: number;
    likedTracks: number;
    savedAlbums: number;
    followedArtists: number;
  } | null;
  tracks: {
    matched: number;
    alreadyExists: number;
    newItems: number;
    ambiguous: number;
    unmatched: number;
    unavailable: number;
    approved: number;
    rejected: number;
  };
  albums: {
    matched: number;
    alreadyExists: number;
    ambiguous: number;
    unmatched: number;
  };
  artists: {
    matched: number;
    alreadyExists: number;
    ambiguous: number;
    unmatched: number;
  };
  ambiguousSamples: AmbiguousMatchItem[];
  unsupportedOperations: string[];
  warnings?: string[];
}

export interface MigrationStatusResponse {
  job: {
    id: string;
    status: string;
    currentStage: string | null;
    totalTasks: number;
    completedTasks: number;
    failedTasks: number;
    skippedTasks: number;
    startedAt: string | null;
    completedAt: string | null;
    tasks: Array<{
      id: string;
      type: string;
      taskLabel?: string;
      destinationPlaylistId?: string | null;
      status: string;
      referenceId: string | null;
      totalItems: number;
      processedItems: number;
      succeededItems: number;
      failedItems: number;
      skippedItems: number;
      batchCursor: string | null;
      lastError: string | null;
    }>;
  } | null;
  progress: {
    progressPercent: number;
    totalItems: number;
    processedItems: number;
    succeededItems: number;
    failedItems: number;
    skippedItems: number;
    estimatedRemainingSeconds: number | null;
  } | null;
  recentErrors: Array<{
    id: string;
    category: string;
    httpStatus: number | null;
    endpoint: string | null;
    message: string;
    retryable: boolean;
    occurredAt: string;
  }>;
}

export interface MigrationReportResponse {
  jobId: string;
  jobStatus: string;
  generatedAt: string;
  verification: {
    status: string;
    verifiedAt: string;
    playlistsChecked: number;
    playlistsFound: number;
    playlistCountMismatches: Array<{
      name: string;
      destinationPlaylistId: string;
      expectedItems: number;
      actualItems: number;
    }>;
    destinationCounts: {
      playlists: number;
      likedTracks: number;
      savedAlbums: number;
      followedArtists: number;
    } | null;
    notes: string[];
  };
  counts: {
    totalOperations: number;
    succeededCount: number;
    failedCount: number;
    skippedCount: number;
    missingTracksCount: number;
    ambiguousMatchesCount: number;
    unmatchedAlbumsCount: number;
    unmatchedArtistsCount: number;
    duplicatesDetectedCount: number;
  };
  missingTracks: Array<{
    title: string;
    artists: string;
    status: string;
    failureReason: string | null;
  }>;
  unmatchedAlbums: Array<{
    name: string;
    artists: string;
    matchStatus: string;
  }>;
  unmatchedArtists: Array<{
    name: string;
    matchStatus: string;
  }>;
  errors: Array<{
    category: string;
    httpStatus: number | null;
    endpoint: string | null;
    message: string;
    retryable: boolean;
    occurredAt: string;
  }>;
  jsonExportPath: string;
  csvExportPath: string;
}
