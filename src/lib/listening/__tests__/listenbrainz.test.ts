import { afterEach, describe, test, expect, vi } from "vitest";
import { buildListensUrl, buildPlayingNowUrl, fetchRecentTracks, parseListens } from "../listenbrainz";
import { findArtwork } from "../artwork";

vi.mock("../artwork", () => ({ findArtwork: vi.fn().mockResolvedValue(null) }));

const PLAYED_AT = 1762300800;

const listen = (title: string, listenedAt: number | null = PLAYED_AT) => ({
  ...(listenedAt === null ? { playing_now: true } : { listened_at: listenedAt }),
  track_metadata: { track_name: title, artist_name: "Frank Ocean", release_name: "Blonde" },
});
const MAPPING = { caa_id: 42, caa_release_mbid: "abc-123" };
const ARCHIVE_COVER = "https://coverartarchive.org/release/abc-123/42-250.jpg";
const mapped = (title: string, listenedAt = PLAYED_AT) => {
  const base = listen(title, listenedAt);
  return { ...base, track_metadata: { ...base.track_metadata, mbid_mapping: MAPPING } };
};
const payload = (...listens: unknown[]) => ({ payload: { count: listens.length, listens } });
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

/** Routes the two ListenBrainz endpoints to canned responses. */
function stubApi(playingNow: () => Response, listens: () => Response): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => (url.includes("playing-now") ? playingNow() : listens()))
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.mocked(findArtwork).mockReset().mockResolvedValue(null);
});

describe("parseListens", () => {
  test("maps a live track and a played track", () => {
    const [live] = parseListens(payload(listen("Pink + White", null)));
    const [played] = parseListens(payload(listen("Nights")));

    expect(live).toMatchObject({
      title: "Pink + White",
      artist: "Frank Ocean",
      album: "Blonde",
      playedAt: null,
      isNowPlaying: true,
    });
    expect(played.isNowPlaying).toBe(false);
    expect(played.playedAt).toEqual(new Date(PLAYED_AT * 1000));
  });

  test("returns an empty list when there are no listens", () => {
    expect(parseListens(payload())).toEqual([]);
  });

  test("tolerates a missing album", () => {
    const [track] = parseListens(
      payload({ listened_at: PLAYED_AT, track_metadata: { track_name: "Nights", artist_name: "Frank Ocean" } })
    );
    expect(track.album).toBe("");
  });

  test("skips malformed entries instead of failing the whole list", () => {
    const tracks = parseListens(payload({ track_metadata: { track_name: 42 } }, null, listen("Nights")));
    expect(tracks.map((t) => t.title)).toEqual(["Nights"]);
  });

  test("gives repeated plays of the same song distinct ids", () => {
    const ids = parseListens(payload(listen("Nights"), listen("Nights", PLAYED_AT - 3600))).map((t) => t.id);
    expect(new Set(ids).size).toBe(2);
  });

  test("throws ListenBrainz's own error message", () => {
    expect(() => parseListens({ code: 404, error: "Cannot find user: x" })).toThrow("Cannot find user");
  });

  test("throws on a payload that isn't a listens response", () => {
    expect(() => parseListens("nope")).toThrow();
    expect(() => parseListens({ something: "else" })).toThrow();
  });
});

describe("URLs", () => {
  test("encode the user name", () => {
    expect(buildPlayingNowUrl("kam/ben")).toBe("https://api.listenbrainz.org/1/user/kam%2Fben/playing-now");
    expect(buildListensUrl("kam ben", 7)).toBe("https://api.listenbrainz.org/1/user/kam%20ben/listens?count=7");
  });
});

describe("fetchRecentTracks", () => {
  const query = { user: "kam", limit: 3 };

  test("puts the live track first and keeps to the limit", async () => {
    stubApi(
      () => json(payload(listen("Live", null))),
      () => json(payload(listen("A", 4), listen("B", 3), listen("C", 2), listen("D", 1)))
    );
    const tracks = await fetchRecentTracks(query);
    expect(tracks.map((t) => t.title)).toEqual(["Live", "A", "B"]);
  });

  test("doesn't repeat the live track when it has already been scrobbled", async () => {
    stubApi(
      () => json(payload(listen("Live", null))),
      () => json(payload(listen("Live", 4), listen("B", 3), listen("C", 2), listen("D", 1)))
    );
    const tracks = await fetchRecentTracks(query);
    expect(tracks.map((t) => t.title)).toEqual(["Live", "B", "C"]);
  });

  test("still shows history when only the now-playing request fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubApi(
      () => json({ code: 500, error: "boom" }, 500),
      () => json(payload(listen("A")))
    );
    expect((await fetchRecentTracks(query)).map((t) => t.title)).toEqual(["A"]);
  });

  test("fails when the history request fails", async () => {
    stubApi(
      () => json(payload()),
      () => new Response("<html>bad gateway</html>", { status: 502 })
    );
    await expect(fetchRecentTracks(query)).rejects.toThrow("502");
  });

  test("adds the covers it finds", async () => {
    vi.mocked(findArtwork).mockImplementation(async ({ title }) => (title === "A" ? "https://art/a.jpg" : null));
    stubApi(
      () => json(payload()),
      () => json(payload(listen("A", 2), listen("B", 1)))
    );
    expect((await fetchRecentTracks(query)).map((t) => t.artworkUrl)).toEqual(["https://art/a.jpg", null]);
  });

  test("falls back to the Cover Art Archive, for the live track too once it's logged", async () => {
    stubApi(
      () => json(payload(listen("Live", null))),
      () => json(payload(mapped("Live", 3), mapped("A", 2), listen("B", 1)))
    );
    expect((await fetchRecentTracks(query)).map((t) => t.artworkUrl)).toEqual([ARCHIVE_COVER, ARCHIVE_COVER, null]);
  });

  test("rejects when aborted while covers are loading", async () => {
    const controller = new AbortController();
    vi.mocked(findArtwork).mockImplementation(async () => {
      controller.abort();
      return null;
    });
    stubApi(
      () => json(payload()),
      () => json(payload(listen("A")))
    );
    await expect(fetchRecentTracks(query, controller.signal)).rejects.toThrow();
  });
});
