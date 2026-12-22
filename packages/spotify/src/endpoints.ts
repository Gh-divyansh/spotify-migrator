/**
 * Verified Spotify Web API base URLs and endpoint constants.
 * Full endpoint verification and capability mapping are expanded in Phase 4.
 */
export const SPOTIFY_ACCOUNTS_BASE_URL = 'https://accounts.spotify.com';
export const SPOTIFY_AUTHORIZE_URL = `${SPOTIFY_ACCOUNTS_BASE_URL}/authorize`;
export const SPOTIFY_TOKEN_URL = `${SPOTIFY_ACCOUNTS_BASE_URL}/api/token`;
export const SPOTIFY_API_BASE_URL = 'https://api.spotify.com/v1';

export const SPOTIFY_ENDPOINTS = {
  me: '/me',
  myPlaylists: '/me/playlists',
  myTracks: '/me/tracks',
  myAlbums: '/me/albums',
  myFollowing: '/me/following',
  myLibrary: '/me/library',
  myLibraryContains: '/me/library/contains',
  recentlyPlayed: '/me/player/recently-played',
  search: '/search',
  playlistItems: (playlistId: string) =>
    `/playlists/${encodeURIComponent(playlistId)}/items`,
} as const;

export const SPOTIFY_OAUTH_SCOPES = [
  'user-read-private',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-public',
  'playlist-modify-private',
  'user-library-read',
  'user-library-modify',
  'user-follow-read',
  'user-follow-modify',
  'user-read-recently-played',
] as const;

export type SpotifyOAuthScope = (typeof SPOTIFY_OAUTH_SCOPES)[number];
