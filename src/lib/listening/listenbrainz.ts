/**
 * ListenBrainz listens, read straight from the browser. Public listens need no key.
 * Apple Music plays reach ListenBrainz through a scrobbler app (docs/specs/listening → Data).
 */
import { findArtwork } from "./artwork";
import { asText, isRecord } from "./json";
import type { Track } from "./types";

const API_ROOT = "https://api.listenbrainz.org/1/user";
const COVER_ROOT = "https://coverartarchive.org/release";

interface RecentTracksQuery {
  user: string;
  limit: number;
}

export const buildPlayingNowUrl = (user: string): string => `${API_ROOT}/${encodeURIComponent(user)}/playing-now`;

export const buildListensUrl = (user: string, count: number): string =>
  `${API_ROOT}/${encodeURIComponent(user)}/listens?count=${count}`;

/** Logged plays that ListenBrainz matched to MusicBrainz come with a Cover Art Archive id. */
function archiveCover(mapping: unknown): string | null {
  if (!isRecord(mapping) || typeof mapping.caa_id !== "number") return null;
  const release = asText(mapping.caa_release_mbid);
  return release ? `${COVER_ROOT}/${encodeURIComponent(release)}/${mapping.caa_id}-250.jpg` : null;
}

function toTrack(raw: unknown): Track | null {
  if (!isRecord(raw) || !isRecord(raw.track_metadata)) return null;
  const title = asText(raw.track_metadata.track_name);
  const artist = asText(raw.track_metadata.artist_name);
  if (!title || !artist) return null;

  const isNowPlaying = raw.playing_now === true;
  const listenedAt = typeof raw.listened_at === "number" ? raw.listened_at : null;

  return {
    id: `${title}::${artist}::${isNowPlaying ? "now" : listenedAt}`,
    title,
    artist,
    album: asText(raw.track_metadata.release_name),
    artworkUrl: archiveCover(raw.track_metadata.mbid_mapping),
    playedAt: !isNowPlaying && listenedAt !== null ? new Date(listenedAt * 1000) : null,
    isNowPlaying,
  };
}

/** Validates a listens payload. Bad entries are dropped; a bad payload throws. */
export function parseListens(body: unknown): Track[] {
  if (!isRecord(body)) throw new Error("ListenBrainz returned a non-JSON-object response");
  if ("error" in body) throw new Error(`ListenBrainz error ${String(body.code)}: ${String(body.error)}`);
  if (!isRecord(body.payload) || !Array.isArray(body.payload.listens)) {
    throw new Error("ListenBrainz response is missing listens");
  }
  return body.payload.listens.map(toTrack).filter((track): track is Track => track !== null);
}

async function requestListens(url: string, signal?: AbortSignal): Promise<Track[]> {
  const res = await fetch(url, { signal, cache: "no-store" });
  // Errors carry a JSON message even on 4xx, so parse before checking status
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok && !(isRecord(body) && "error" in body)) {
    throw new Error(`ListenBrainz request failed with HTTP ${res.status}`);
  }
  return parseListens(body);
}

/** The live track, or null. History is still worth showing when only this request fails. */
async function requestPlayingNow(user: string, signal?: AbortSignal): Promise<Track | null> {
  try {
    const [live] = await requestListens(buildPlayingNowUrl(user), signal);
    return live ?? null;
  } catch (error) {
    if (!signal?.aborted) console.warn(`[listening] ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** Scrobblers log a play before it ends, so the live track can already top the history. */
function mergeLive(live: Track | null, history: Track[]): Track[] {
  if (!live) return history;
  const [latest, ...older] = history;
  const isLogged = latest?.title === live.title && latest.artist === live.artist;
  return isLogged ? [{ ...live, artworkUrl: live.artworkUrl ?? latest.artworkUrl }, ...older] : [live, ...history];
}

export async function fetchRecentTracks({ user, limit }: RecentTracksQuery, signal?: AbortSignal): Promise<Track[]> {
  const [live, history] = await Promise.all([
    requestPlayingNow(user, signal),
    requestListens(buildListensUrl(user, limit), signal),
  ]);
  const tracks = mergeLive(live, history).slice(0, limit);
  const withCovers = await Promise.all(
    tracks.map(async (track) => ({ ...track, artworkUrl: (await findArtwork(track)) ?? track.artworkUrl }))
  );
  // Cover lookups outlive an abort so they can be reused; the result must not
  signal?.throwIfAborted();
  return withCovers;
}
