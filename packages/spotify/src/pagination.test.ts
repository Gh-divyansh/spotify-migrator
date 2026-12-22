import { describe, expect, it, vi } from 'vitest';
import {
  fetchAllFollowedArtists,
  paginateCursor,
  paginateOffset,
  SpotifyClient,
} from './index.js';

describe('Spotify pagination helpers', () => {
  it('follows offset next URLs and stops on repeated URLs', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [{ id: '1' }, { id: '2' }],
            next: 'https://api.spotify.com/v1/me/tracks?offset=2&limit=2',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [{ id: '3' }],
            next: null,
          }),
          { status: 200 },
        ),
      );

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: fetchMock,
    });

    const items = await paginateOffset<{ id: string }>(client, '/me/tracks', {
      limit: 2,
    });
    expect(items).toEqual([{ id: '1' }, { id: '2' }, { id: '3' }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Loop guard against self-referential next URL.
    const loopFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          items: [{ id: 'dup' }],
          next: 'https://api.spotify.com/v1/loop?offset=0',
        }),
        { status: 200 },
      ),
    );
    const loopClient = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: loopFetch,
    });
    const loopItems = await paginateOffset<{ id: string }>(
      loopClient,
      'https://api.spotify.com/v1/loop?offset=0',
    );
    expect(loopItems).toEqual([{ id: 'dup' }]);
    expect(loopFetch).toHaveBeenCalledTimes(1);
  });

  it('follows cursor pagination for followed artists and stops when cursor repeats', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            artists: {
              items: [{ id: 'art-1', name: 'Artist One' }],
              next: 'https://api.spotify.com/v1/me/following?type=artist&after=art-1',
              cursors: { after: 'art-1' },
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            artists: {
              items: [{ id: 'art-2', name: 'Artist Two' }],
              next: null,
              cursors: { after: null },
            },
          }),
          { status: 200 },
        ),
      );

    const client = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: fetchMock,
    });

    const artists = await fetchAllFollowedArtists(client);
    expect(artists.map((a) => a.id)).toEqual(['art-1', 'art-2']);

    const repeatedFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          items: [{ id: 'x' }],
          next: null,
          cursors: { after: 'same-cursor' },
        }),
        { status: 200 },
      ),
    );
    const repeatedClient = new SpotifyClient({
      getAccessToken: async () => 'token-1',
      fetchFn: repeatedFetch,
    });
    const result = await paginateCursor<{ id: string }>(
      repeatedClient,
      '/custom',
      (page) => page,
    );
    expect(result).toHaveLength(2); // stops once cursor repeats
    expect(repeatedFetch).toHaveBeenCalledTimes(2);
  });
});
