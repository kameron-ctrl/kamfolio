/**
 * Album covers from Apple's iTunes Search API, which needs no key and sends CORS
 * headers. ListenBrainz has no cover for a track that's still playing.
 */
import { asText, isRecord, type JsonRecord } from "./json";
import type { Track } from "./types";

type Song = Pick<Track, "title" | "artist" | "album">;

const SEARCH_URL = "https://itunes.apple.com/search";
/** Apple often leaves the song itself out, but lists others from the same album. */
const RESULT_LIMIT = 50;
const COVER_SIZE = "300x300bb";
/** A slow lookup shouldn't hold up the track list. */
const TIMEOUT_MS = 2_500;

/** Finished and in-flight lookups. Polling repeats every 30s and Apple limits requests per visitor. */
const lookups = new Map<string, Promise<string | null>>();

/** Built from a string because the project's TypeScript target rejects `u` in regex literals. */
const NOT_LETTER_OR_NUMBER = new RegExp("[^\\p{L}\\p{N}]", "gu");

const normalize = (value: string): string => value.toLowerCase().replace(NOT_LETTER_OR_NUMBER, "");

const isSameText = (value: unknown, wanted: string): boolean => {
  const text = normalize(asText(value));
  return text !== "" && text === normalize(wanted);
};

/** Either side may credit extra artists. */
const isSameArtist = (value: unknown, wanted: string): boolean => {
  const [found, expected] = [normalize(asText(value)), normalize(wanted)];
  return found !== "" && expected !== "" && (found.includes(expected) || expected.includes(found));
};

/** Any song from the played album has the right cover; failing that, the same song on another release. */
const pickResult = (results: JsonRecord[], song: Song): JsonRecord | undefined => {
  const byArtist = results.filter((result) => isSameArtist(result.artistName, song.artist));
  return (
    byArtist.find((result) => isSameText(result.collectionName, song.album)) ??
    byArtist.find((result) => isSameText(result.trackName, song.title))
  );
};

async function searchCover(song: Song): Promise<string | null> {
  const params = new URLSearchParams({
    term: `${song.title} ${song.artist}`,
    entity: "song",
    country: "US",
    limit: String(RESULT_LIMIT),
  });
  const res = await fetch(`${SEARCH_URL}?${params}`);
  if (!res.ok) throw new Error(`Cover lookup failed with HTTP ${res.status}`);

  const body: unknown = await res.json();
  const results: unknown[] = isRecord(body) && Array.isArray(body.results) ? body.results : [];
  const url = asText(pickResult(results.filter(isRecord), song)?.artworkUrl100);
  return url ? url.replace("100x100bb", COVER_SIZE) : null;
}

function lookUp(song: Song): Promise<string | null> {
  const key = [song.title, song.artist, song.album].map(normalize).join("::");
  const known = lookups.get(key);
  if (known) return known;

  const lookup = searchCover(song).catch((error: unknown) => {
    // Forget failures so the next poll tries again
    lookups.delete(key);
    console.warn(`[listening] ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  lookups.set(key, lookup);
  return lookup;
}

/** The song's cover, or null when there's no confident match or Apple is slow to answer. */
export async function findArtwork(song: Song): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookUp(song), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
