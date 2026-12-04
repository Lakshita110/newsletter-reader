import { describe, expect, it } from "vitest";
import { topPublicationOf } from "./top-publications";

describe("topPublicationOf", () => {
  it("matches a paper by its link's host, including subdomains", () => {
    expect(topPublicationOf("https://www.nytimes.com/2026/12/03/world/middleeast/iran-hormuz.html")).toBe("nytimes");
    expect(topPublicationOf("https://www.ft.com/content/abc")).toBe("ft");
  });

  it("treats both BBC domains as one newsroom", () => {
    expect(topPublicationOf("https://www.bbc.co.uk/news/world-1")).toBe("bbc");
    expect(topPublicationOf("https://www.bbc.com/news/world-2")).toBe("bbc");
  });

  it("doesn't match look-alike hosts, other sites, or non-URLs", () => {
    expect(topPublicationOf("https://notnytimes.com/x")).toBeNull();
    expect(topPublicationOf("https://simonwillison.net/2026/Dec/3/")).toBeNull();
    expect(topPublicationOf("urn:guid:123")).toBeNull();
    expect(topPublicationOf(undefined)).toBeNull();
  });
});
