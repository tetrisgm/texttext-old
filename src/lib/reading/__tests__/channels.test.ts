import { describe, expect, it } from "vitest";
import { channelForSource, registrableHost } from "../channels";

/** RSS source metadata classification. */

describe("placing a source in a channel", () => {
  it("knows the publishers it was told about, whatever the feed's host looks like", () => {
    expect(channelForSource({ siteUrl: "https://www.theverge.com" })).toBe("Technology");
    expect(channelForSource({ endpointUrl: "https://feeds.arstechnica.com/arstechnica/index" })).toBe("Technology");
    expect(channelForSource({ endpointUrl: "https://feeds.bbci.co.uk/news/world/rss.xml" })).toBe("World");
    expect(channelForSource({ siteUrl: "https://news.ycombinator.com" })).toBe("Technology");
    expect(channelForSource({ siteUrl: "https://www.polygon.com" })).toBe("Games");
  });

  it("falls back to the words in the name, on whole words only", () => {
    expect(channelForSource({ name: "Indie Game Roundup", siteUrl: "https://example.test" })).toBe("Games");
    expect(channelForSource({ name: "Architecture Weekly", siteUrl: "https://example.test" })).toBe("Design");
    // "ai" must not match inside "airing", "said" or "rails".
    expect(channelForSource({ name: "Airing Cupboard Diaries", siteUrl: "https://example.test" })).toBeNull();
    // "search" must not answer for "research".
    expect(channelForSource({ name: "Research Notes", siteUrl: "https://example.test" })).toBe("Science");
  });

  it("says nothing rather than guessing", () => {
    expect(channelForSource({ name: "Ramine", siteUrl: "https://ramine.test" })).toBeNull();
    expect(channelForSource({})).toBeNull();
  });

  it("reads the registrable host through two-part suffixes", () => {
    expect(registrableHost("https://feeds.bbci.co.uk/news/world/rss.xml")).toBe("bbci.co.uk");
    expect(registrableHost("https://www.theguardian.com/world/rss")).toBe("theguardian.com");
    expect(registrableHost("theverge.com")).toBe("theverge.com");
    expect(registrableHost("not a url at all")).toBeNull();
    expect(registrableHost(null)).toBeNull();
  });
});
