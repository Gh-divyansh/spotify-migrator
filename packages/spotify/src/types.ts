export type CapabilityStatus =
  | 'SUPPORTED'
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'RESTRICTED_BY_TIER'
  | 'NOT_YET_TESTED'
  | 'TEMPORARILY_UNAVAILABLE';

export type AccountRole = 'SOURCE' | 'DESTINATION';

export interface SpotifyApiErrorPayload {
  error:
    | {
        status?: number;
        message?: string;
      }
    | string;
  error_description?: string;
}

export interface SpotifyImage {
  url: string;
  height: number | null;
  width: number | null;
}

export interface SpotifyUserProfile {
  id: string;
  display_name?: string | null;
  country?: string;
  product?: string;
  images?: SpotifyImage[];
  external_urls?: {
    spotify?: string;
  };
  uri?: string;
}

export interface SpotifyTokenResponse {
  access_token: string;
  token_type: string;
  scope?: string;
  expires_in: number;
  refresh_token?: string;
}

export type SpotifyErrorCategory =
  | 'RATE_LIMIT'
  | 'AUTH'
  | 'PERMISSION'
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'NETWORK'
  | 'INTERNAL'
  | 'UNKNOWN';

export interface SpotifyPagingResponse<T> {
  href?: string;
  items: T[];
  limit?: number;
  next: string | null;
  offset?: number;
  previous?: string | null;
  total?: number;
}

export interface SpotifyCursorPagingResponse<T> {
  href?: string;
  items: T[];
  limit?: number;
  next: string | null;
  cursors?: {
    after?: string | null;
    before?: string | null;
  };
  total?: number;
}

export interface SpotifyArtistRef {
  id: string | null;
  name: string;
  uri?: string | null;
  genres?: string[];
  images?: SpotifyImage[];
}

export interface SpotifyAlbumRef {
  id: string | null;
  name: string;
  uri?: string | null;
  artists?: SpotifyArtistRef[];
  release_date?: string | null;
  total_tracks?: number | null;
  album_type?: string | null;
  external_ids?: {
    upc?: string;
  };
  images?: SpotifyImage[];
}

export interface SpotifyTrackObject {
  id: string | null;
  uri?: string | null;
  name: string;
  artists?: SpotifyArtistRef[];
  album?: SpotifyAlbumRef | null;
  duration_ms?: number | null;
  explicit?: boolean | null;
  is_local?: boolean;
  external_ids?: {
    isrc?: string;
  };
  type?: string;
}

export interface SpotifyPlaylistSummary {
  id: string;
  uri?: string | null;
  name: string;
  description?: string | null;
  public?: boolean | null;
  collaborative?: boolean;
  owner?: {
    id?: string | null;
    display_name?: string | null;
  } | null;
  snapshot_id?: string | null;
  items?: {
    total?: number;
  };
  tracks?: {
    total?: number;
  };
}

export interface SpotifyPlaylistEntry {
  added_at?: string | null;
  added_by?: {
    id?: string | null;
  } | null;
  is_local?: boolean;
  item?: SpotifyTrackObject | null;
  track?: SpotifyTrackObject | null;
}

export interface SpotifySavedTrackEntry {
  added_at?: string | null;
  track: SpotifyTrackObject | null;
}

export interface SpotifySavedAlbumEntry {
  added_at?: string | null;
  album: SpotifyAlbumRef | null;
}

export interface SpotifyFollowedArtistsResponse {
  artists: SpotifyCursorPagingResponse<SpotifyArtistRef>;
}
