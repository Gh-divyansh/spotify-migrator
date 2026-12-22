import { describe, expect, it } from 'vitest';
import {
  matchAlbum,
  matchArtist,
  matchTrack,
  normalizeTitle,
} from './index.js';

describe('conservative matching engine', () => {
  it('normalizes diacritics, punctuation, feat. suffixes, and remaster tags', () => {
    expect(normalizeTitle('Café (feat. Guest) - 2011 Remaster')).toBe('cafe');
    expect(normalizeTitle('Rock & Roll [Remastered 2020]')).toBe('rock and roll');
  });

  it('matches by EXACT_ID, EXACT_ISRC, and EXACT_TITLE_ARTIST priority', () => {
    const exactId = matchTrack(
      { id: 't1', title: 'Song', artists: ['Artist'] },
      [
        { id: 't2', isrc: 'ISRC1', title: 'Song', artists: ['Artist'] },
        { id: 't1', title: 'Song', artists: ['Artist'] },
      ],
    );
    expect(exactId.status).toBe('MATCHED');
    expect(exactId.method).toBe('EXACT_ID');
    expect(exactId.confidenceScore).toBe(1);

    const exactIsrc = matchTrack(
      { id: 'src-old', isrc: 'USXXX2600001', title: 'Song', artists: ['Artist'] },
      [{ id: 'dst-new', isrc: 'usxxx2600001', title: 'Song (Single)', artists: ['Artist'] }],
    );
    expect(exactIsrc.status).toBe('MATCHED');
    expect(exactIsrc.method).toBe('EXACT_ISRC');
    expect(exactIsrc.destination?.id).toBe('dst-new');

    const exactTitleArtist = matchTrack(
      { title: 'Midnight City', artists: ['M83'], durationMs: 243_000 },
      [{ id: 'm83-1', title: 'Midnight City', artists: ['M83'], durationMs: 243_500 }],
    );
    expect(exactTitleArtist.status).toBe('MATCHED');
    expect(exactTitleArtist.method).toBe('EXACT_TITLE_ARTIST');
  });

  it('rejects live, acoustic, remix, and large duration mismatches', () => {
    const liveMismatch = matchTrack(
      { title: 'Everlong', artists: ['Foo Fighters'], durationMs: 250_000 },
      [
        {
          id: 'live-1',
          title: 'Everlong (Live)',
          artists: ['Foo Fighters'],
          durationMs: 251_000,
        },
        {
          id: 'ac-1',
          title: 'Everlong - Acoustic',
          artists: ['Foo Fighters'],
          durationMs: 250_000,
        },
        {
          id: 'remix-1',
          title: 'Everlong (Club Remix)',
          artists: ['Foo Fighters'],
          durationMs: 250_000,
        },
      ],
    );
    expect(liveMismatch.status).toBe('UNMATCHED');
    expect(liveMismatch.destination).toBeNull();

    const durationMismatch = matchTrack(
      { title: 'Everlong', artists: ['Foo Fighters'], durationMs: 250_000 },
      [
        {
          id: 'wrong-len',
          title: 'Everlong',
          artists: ['Foo Fighters'],
          durationMs: 270_000,
        },
      ],
    );
    expect(durationMismatch.status).toBe('UNMATCHED');
  });

  it('marks explicit/clean disagreements and close ties as AMBIGUOUS', () => {
    const explicitConflict = matchTrack(
      {
        title: 'Track A',
        artists: ['Artist A'],
        explicit: true,
        durationMs: 200_000,
      },
      [
        {
          id: 'clean-1',
          title: 'Track A',
          artists: ['Artist A'],
          explicit: false,
          durationMs: 200_000,
        },
      ],
    );
    expect(explicitConflict.status).toBe('AMBIGUOUS');
    expect(explicitConflict.failureReason).toMatch(/Explicit\/clean/i);

    const tied = matchTrack(
      { title: 'Track B', artists: ['Artist B'], durationMs: 200_000 },
      [
        { id: 'c1', title: 'Track B', artists: ['Artist B'], durationMs: 200_000 },
        { id: 'c2', title: 'Track B', artists: ['Artist B'], durationMs: 200_500 },
      ],
    );
    expect(tied.status).toBe('AMBIGUOUS');
    expect(tied.candidates).toHaveLength(2);
  });

  it('handles local/unavailable tracks without matching', () => {
    const local = matchTrack(
      { title: 'Demo.mp3', artists: ['Me'], isLocal: true },
      [{ id: 'x', title: 'Demo.mp3', artists: ['Me'] }],
    );
    expect(local.status).toBe('UNAVAILABLE');
  });

  it('matches albums conservatively and flags duplicate artist names as AMBIGUOUS', () => {
    const alb = matchAlbum(
      {
        id: 'alb-old',
        upc: '123456',
        name: 'Discovery',
        artists: ['Daft Punk'],
      },
      [
        {
          id: 'alb-new',
          upc: '123456',
          name: 'Discovery',
          artists: ['Daft Punk'],
        },
      ],
    );
    expect(alb.status).toBe('MATCHED');
    expect(alb.destination?.id).toBe('alb-new');

    const ambArtist = matchArtist(
      { id: 'art-src', name: 'Phoenix' },
      [
        { id: 'art-1', name: 'Phoenix' },
        { id: 'art-2', name: 'Phoenix' },
      ],
    );
    expect(ambArtist.status).toBe('AMBIGUOUS');

    const noArtist = matchArtist(
      { id: 'art-src', name: 'Exact Name' },
      [{ id: 'art-other', name: 'Exact Name Band' }],
    );
    expect(noArtist.status).toBe('UNMATCHED');
  });
});
