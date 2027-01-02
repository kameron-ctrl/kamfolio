import { afterEach, beforeEach, describe, test, expect, vi } from "vitest";

const song = (trackName: string, artistName: string, collectionName: string, art: string) => ({
  trackName,
  artistName,
  collectionName,
  artworkUrl100: `https://is1-ssl.mzstatic.com/${art}/100x100bb.jpg`,
});
const nights = { title: "Nights", artist: "Frank Ocean", album: "Blonde" };
const respond = (...results: unknown[]) => vi.fn(async () => new Response(JSON.stringify({ results })));

let findArtwork: typeof import("../artwork").findArtwork;

beforeEach(async () => {
  // Fresh module per test, so the cover cache starts empty
  vi.resetModules();
  ({ findArtwork } = await import("../artwork"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("findArtwork", () => {
  test("takes the cover from another song on the same album, at 300px", async () => {
    vi.stubGlobal(
      "fetch",
      respond(song("Swim Good", "Frank Ocean", "Nostalgia", "wrong"), song("White Ferrari", "Frank Ocean", "Blonde", "right"))
    );
    expect(await findArtwork(nights)).toBe("https://is1-ssl.mzstatic.com/right/300x300bb.jpg");
  });

  test("falls back to the same song on another release", async () => {
    vi.stubGlobal(
      "fetch",
      respond(song("Swim Good", "Frank Ocean", "Nostalgia", "wrong"), song("Nights", "Frank Ocean", "Hits", "right"))
    );
    expect(await findArtwork(nights)).toContain("/right/");
  });

  test("doesn't take a longer album name for the played one", async () => {
    vi.stubGlobal("fetch", respond(song("Black Skinhead", "Kanye West", "Yeezus", "wrong")));
    expect(await findArtwork({ title: "Ghost Town", artist: "Kanye West", album: "ye" })).toBeNull();
  });

  test("doesn't match names made only of punctuation", async () => {
    vi.stubGlobal("fetch", respond(song("???", "Someone", "...", "wrong")));
    expect(await findArtwork({ title: "?", artist: "!!!", album: "" })).toBeNull();
  });

  test("prefers the album that was played", async () => {
    vi.stubGlobal(
      "fetch",
      respond(song("Nights", "Frank Ocean", "Some Compilation", "other"), song("Nights", "Frank Ocean", "Blonde", "right"))
    );
    expect(await findArtwork(nights)).toContain("/right/");
  });

  test("ignores case, punctuation and extra credited artists", async () => {
    vi.stubGlobal("fetch", respond(song("Pink + White", "Frank Ocean & Beyoncé", "Blonde", "right")));
    expect(await findArtwork({ title: "pink white", artist: "Frank Ocean", album: "" })).toContain("/right/");
  });

  test("keeps titles in other scripts apart", async () => {
    vi.stubGlobal("fetch", respond(song("夜に駆ける", "YOASOBI", "THE BOOK", "wrong")));
    expect(await findArtwork({ title: "群青", artist: "YOASOBI", album: "" })).toBeNull();
  });

  test("returns null when nothing matches", async () => {
    vi.stubGlobal("fetch", respond(song("Nights", "Someone Else", "Blonde", "wrong"), { trackName: 42 }));
    expect(await findArtwork(nights)).toBeNull();
  });

  test("asks once per song", async () => {
    const fetchMock = respond(song("Nights", "Frank Ocean", "Blonde", "right"));
    vi.stubGlobal("fetch", fetchMock);
    await findArtwork(nights);
    await findArtwork(nights);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("returns null on a failed lookup and retries next time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("rate limited")));
    expect(await findArtwork(nights)).toBeNull();

    vi.stubGlobal("fetch", respond(song("Nights", "Frank Ocean", "Blonde", "right")));
    expect(await findArtwork(nights)).toContain("/right/");
  });

  test("gives up waiting on a slow lookup", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    const result = findArtwork(nights);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBeNull();
  });
});
