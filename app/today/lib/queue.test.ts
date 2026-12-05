import { describe, expect, it } from "vitest";
import type { InboxItem } from "@/app/lib/feed-types";
import {
  buildTodayQueue,
  MAX_STORIES_PER_SOURCE,
  MAX_UNPICKED_STORIES,
  readingOrder,
  TODAY_LIMIT,
  TODAY_NEWSLETTER_SLOTS,
  importanceBoostHours,
  MAX_IMPORTANCE_BOOST_HOURS,
  MAJOR_NEWS_COVERAGE,
  CONTINUE_READING_DAYS,
  MAX_CONTINUE_READING,
  FRONT_PAGE_HOURS,
} from "./queue";

const now = new Date("2026-11-16T12:00:00Z");
const hoursAgo = (n: number) => new Date(now.getTime() - n * 3_600_000).toISOString();
const daysAgo = (n: number) => hoursAgo(n * 24);

function item(id: string, kind: "gmail" | "rss", date: string, extra: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    sourceKind: kind,
    subject: id,
    from: "x",
    date,
    snippet: "",
    publicationName: "Pub",
    // One outlet per item unless a test says otherwise, so the per-source cap only bites where intended.
    publicationKey: `pub-${id}`,
    ...extra,
  };
}

const build = (items: InboxItem[], extra: Partial<Parameters<typeof buildTodayQueue>[0]> = {}) =>
  buildTodayQueue({ items, statusById: {}, savedById: {}, recommendedIds: [], now, ...extra });

const ids = (list: InboxItem[]) => list.map((i) => i.id);

describe("buildTodayQueue", () => {
  it("is mostly newest first, with stories and newsletters in one list", () => {
    const q = build(
      [
        item("story-new", "rss", hoursAgo(1)),
        item("nl-new", "gmail", hoursAgo(2)),
        item("story-old", "rss", hoursAgo(9)),
        item("nl-yesterday", "gmail", hoursAgo(30)),
      ],
      { recommendedIds: ["story-old"] }
    );
    // story-old is a top pick (+2h): 7h "ago" still sorts after the newer items.
    expect(ids(q.feed)).toEqual(["story-new", "nl-new", "story-old", "nl-yesterday"]);
  });

  it("keeps a week of unread newsletters in Today, and a month in the Newsletters view", () => {
    const q = build([
      item("nl-today", "gmail", hoursAgo(3)),
      item("nl-thanksgiving", "gmail", daysAgo(3)),
      item("nl-two-weeks", "gmail", daysAgo(14)),
      item("nl-old", "gmail", daysAgo(40)),
    ]);
    expect(ids(q.feed)).toEqual(["nl-today", "nl-thanksgiving"]);
    expect(ids(q.newsletters)).toEqual(["nl-today", "nl-thanksgiving", "nl-two-weeks"]);
    expect(ids(readingOrder(q, "newsletters"))).toEqual(["nl-today", "nl-thanksgiving", "nl-two-weeks"]);
  });

  it("leads with the most widely covered story, even one that broke after the ranking", () => {
    const q = build(
      [
        item("pick-a", "rss", hoursAgo(5), { coverage: 1 }),
        item("pick-b", "rss", hoursAgo(6), { coverage: 0 }),
        item("breaking", "rss", hoursAgo(1), { coverage: 4 }),
      ],
      { recommendedIds: ["pick-a", "pick-b"] }
    );
    expect(ids(q.feed)).toEqual(["breaking", "pick-a", "pick-b"]);
  });

  it("lets an important story rise a few hours, but no further", () => {
    const q = build(
      [
        item("fresh-minor", "rss", hoursAgo(1)),
        item("big-news", "rss", hoursAgo(6), { coverage: 3 }), // +6h coverage +2h top pick = 8h
        item("old-big", "rss", hoursAgo(12), { coverage: 9 }), // capped at +8h: still behind
      ],
      { recommendedIds: ["big-news"] }
    );
    expect(ids(q.feed)).toEqual(["big-news", "fresh-minor", "old-big"]);
  });

  it("caps the boost and never boosts newsletters", () => {
    expect(importanceBoostHours(item("s", "rss", hoursAgo(1), { coverage: 9 }), 0)).toBe(8);
    const onHerInterests = item("AI agents on GPUs", "rss", hoursAgo(1), { coverage: 9 });
    expect(importanceBoostHours(onHerInterests, 0)).toBe(MAX_IMPORTANCE_BOOST_HOURS);
    expect(importanceBoostHours(item("s", "rss", hoursAgo(1)), 7)).toBe(1);
    expect(importanceBoostHours(item("s", "rss", hoursAgo(1)), undefined)).toBe(0);
    expect(importanceBoostHours(item("n", "gmail", hoursAgo(1), { coverage: 9 }), 0)).toBe(0);
  });

  it("keeps opened items in place, saved in its own list, and drops read and overflow items", () => {
    const q = build(
      [
        item("n-new", "gmail", daysAgo(0)),
        item("n-read", "gmail", daysAgo(1)),
        item("n-progress", "gmail", daysAgo(3)),
        item("r-opened", "rss", hoursAgo(2)),
        item("n-progress-old", "gmail", daysAgo(10)),
        item("n-saved", "gmail", daysAgo(40)),
        item("r-1", "rss", daysAgo(0)),
        item("r-overflow", "rss", daysAgo(0), { isOverflow: true }),
      ],
      {
        statusById: {
          "n-read": "read",
          "n-progress": "in-progress",
          "r-opened": "in-progress",
          "n-progress-old": "in-progress",
          "n-saved": "read",
        },
        savedById: { "n-saved": true },
      }
    );
    // Opening doesn't move or remove anything; only a half-read issue that has
    // aged out of the feed is kept visible under "Continue reading".
    expect(ids(q.feed)).toEqual(["r-1", "n-new", "r-opened", "n-progress"]);
    expect(ids(q.continue)).toEqual(["n-progress-old"]);
    expect(ids(q.newsletters)).toEqual(["n-new", "n-progress", "n-progress-old"]);
    expect(ids(q.saved)).toEqual(["n-saved"]);
    expect(ids(readingOrder(q, "today"))).toEqual(["r-1", "n-new", "r-opened", "n-progress", "n-progress-old"]);
  });

  it("never brings back an opened story once it has aged out of Today", () => {
    // Stories leave the pool after a day; one she tapped (and read on the
    // publisher's site) three days ago must not resurface at the top.
    const q = build(
      [item("r-new", "rss", hoursAgo(1)), item("r-old-opened", "rss", daysAgo(3), { isOverflow: true })],
      {
        statusById: { "r-old-opened": "in-progress" },
        // The old story is no longer ranked, so it has no place in the feed.
        recommendedIds: ["r-new"],
      }
    );
    expect(ids(q.continue)).toEqual([]);
  });

  it("shows one version of each story; other outlets' versions fold into More stories", () => {
    const same = (id: string, others: string[]) => item(id, "rss", hoursAgo(1), { coverage: 2, sameStoryIds: others });
    const q = build(
      [
        same("wsj-huang", ["nyt-huang", "ft-huang"]),
        same("nyt-huang", ["wsj-huang", "ft-huang"]),
        same("ft-huang", ["wsj-huang", "nyt-huang"]),
        item("spain", "rss", hoursAgo(2)),
      ],
      { recommendedIds: ["nyt-huang", "wsj-huang", "ft-huang", "spain"] }
    );
    expect(ids(q.feed)).toEqual(["nyt-huang", "spain"]);
    expect(ids(q.more).sort()).toEqual(["ft-huang", "wsj-huang"]);
  });

  it("shows a ranked story even if it was marked overflow", () => {
    const q = build([item("ov", "rss", daysAgo(0), { isOverflow: true })], { recommendedIds: ["ov"] });
    expect(ids(q.feed)).toEqual(["ov"]);
  });

  it("lifts stories on her interests and prefers them for the spare places", () => {
    const q = build([
      item("Celebrity wedding photos", "rss", hoursAgo(1)),
      item("How Databricks agents read your files", "rss", hoursAgo(3)),
      item("Local weather", "rss", hoursAgo(2)),
    ]);
    // Two of her topics (ML infrastructure, agents & files): +3h, so it moves
    // ahead of fresher general news.
    expect(ids(q.feed)[0]).toBe("How Databricks agents read your files");
  });

  it("caps unpicked stories", () => {
    const stories = Array.from({ length: MAX_UNPICKED_STORIES + 5 }, (_, i) => item(`r${i}`, "rss", hoursAgo(i)));
    const q = build(stories);
    expect([...q.feed, ...q.more]).toHaveLength(MAX_UNPICKED_STORIES);
  });

  it("folds unpicked stories a newsletter already covered, but never a ranker pick", () => {
    const covered = { byId: "g1", publicationName: "Stratechery", subject: "x", matched: ["Nvidia", "China"] };
    const q = build(
      [
        item("r-a", "rss", daysAgo(0), { coveredBy: covered }),
        item("r-b", "rss", daysAgo(0)),
        item("r-picked", "rss", daysAgo(0), { coveredBy: covered }),
      ],
      { recommendedIds: ["r-picked"] }
    );
    expect(ids(q.feed)).toEqual(["r-picked", "r-b"]);
    expect(ids(q.covered)).toEqual(["r-a"]);
  });
});

describe("keeping Today short", () => {
  it("shows the best stories up to the limit and folds the rest, out of the reading count", () => {
    const stories = Array.from({ length: TODAY_LIMIT + 4 }, (_, i) => item(`s${i}`, "rss", hoursAgo(1)));
    const q = build(stories, { recommendedIds: stories.map((s) => s.id) });
    expect(ids(q.feed)).toEqual(ids(stories.slice(0, TODAY_LIMIT)));
    expect(ids(q.more)).toEqual(ids(stories.slice(TODAY_LIMIT)));
    expect(readingOrder(q, "today")).toHaveLength(TODAY_LIMIT);
  });

  it("is a top 10 mixing news and newsletters", () => {
    const stories = Array.from({ length: 12 }, (_, i) => item(`s${i}`, "rss", hoursAgo(1 + i / 10)));
    const letters = Array.from({ length: 6 }, (_, i) => item(`nl${i}`, "gmail", hoursAgo(2 + i)));
    const q = build([...stories, ...letters], { recommendedIds: ids(stories) });
    expect(q.feed).toHaveLength(TODAY_LIMIT);
    expect(q.feed.filter((i) => i.sourceKind === "gmail")).toHaveLength(TODAY_NEWSLETTER_SLOTS);
    expect(ids(q.more)).toEqual(ids(stories.slice(TODAY_LIMIT - TODAY_NEWSLETTER_SLOTS)));
    expect(q.newsletters).toHaveLength(6);
  });

  it("lets newsletters fill the top 10 on a slow news day", () => {
    const letters = Array.from({ length: 12 }, (_, i) => item(`nl${i}`, "gmail", hoursAgo(i + 1)));
    const q = build([item("only-story", "rss", hoursAgo(0.5)), ...letters], { recommendedIds: ["only-story"] });
    expect(ids(q.feed)).toEqual(["only-story", ...ids(letters.slice(0, TODAY_LIMIT - 1))]);
  });

  it("lets no single outlet take over the list", () => {
    const nyt = Array.from({ length: 5 }, (_, i) =>
      item(`nyt${i}`, "rss", hoursAgo(1), { publicationKey: "rss:nyt", coverage: 3 })
    );
    const other = item("ft", "rss", hoursAgo(2));
    const q = build([...nyt, other], { recommendedIds: [...ids(nyt), "ft"] });
    expect(ids(q.feed)).toEqual(["nyt0", "nyt1", "nyt2", "ft"].slice(0, MAX_STORIES_PER_SOURCE + 1));
    expect(ids(q.more)).toEqual(["nyt3", "nyt4"]);
  });

  it("treats posts from newsletter-style RSS feeds as newsletters, not ranked news", () => {
    const essay = item("essay", "rss", daysAgo(9), { longform: true });
    const q = build([essay, item("fresh-essay", "rss", hoursAgo(3), { longform: true })]);
    expect(ids(q.newsletters)).toEqual(["fresh-essay", "essay"]);
    expect(ids(q.feed)).toEqual(["fresh-essay"]);
    expect(q.more).toEqual([]);
  });

  it("treats an issue as read or saved if she finished or saved any copy of it", () => {
    const q = build(
      [
        item("kept-1", "gmail", hoursAgo(1), { duplicateIds: ["hidden-1"] }),
        item("kept-2", "gmail", hoursAgo(2), { duplicateIds: ["hidden-2"] }),
      ],
      { statusById: { "hidden-1": "read" }, savedById: { "hidden-2": true } }
    );
    expect(ids(q.feed)).toEqual([]);
    expect(ids(q.saved)).toEqual(["kept-2"]);
  });

  it("keeps a breaking story several outlets carry ahead of a burst of on-interest posts", () => {
    const aiPosts = Array.from({ length: MAX_UNPICKED_STORIES + 3 }, (_, i) =>
      item(`ai-${i}`, "rss", hoursAgo(1), { subject: `New LLM agents release ${i}` })
    );
    const hormuz = item("hormuz", "rss", hoursAgo(2), {
      subject: "Iran Is Hitting Ships and U.S. Drones as Hormuz Fighting Escalates",
      coverage: MAJOR_NEWS_COVERAGE,
    });
    const q = build([...aiPosts, hormuz]);
    // It's the most covered story, so it leads the top stories and is in Today's ten.
    expect(ids(q.feed)).toContain("hormuz");
    expect(ids(q.feed).slice(0, 3)).toContain("hormuz");
  });

  describe("top publications", () => {
    const paper = (id: string, host: string, date: string, extra: Partial<InboxItem> = {}) =>
      item(id, "rss", date, { externalUrl: `https://www.${host}/2026/${id}`, publicationKey: `rss:${host}`, ...extra });

    it("gives each top paper's front-page story a place in Today, even when the ranker picked others", () => {
      const aiPicks = Array.from({ length: 8 }, (_, i) =>
        item(`ai-${i}`, "rss", hoursAgo(1), { subject: `LLM agents release ${i}` })
      );
      const q = build(
        [
          ...aiPicks,
          // Fetched after the ranking run or passed over by it: flagged overflow.
          paper("nyt", "nytimes.com", hoursAgo(3), { isOverflow: true }),
          paper("wsj", "wsj.com", hoursAgo(4), { isOverflow: true }),
          paper("ft", "ft.com", hoursAgo(5), { isOverflow: true }),
        ],
        { recommendedIds: aiPicks.map((i) => i.id) }
      );
      expect(ids(q.feed)).toEqual(expect.arrayContaining(["nyt", "wsj", "ft"]));
    });

    it("leads with the paper's most widely covered story, one per paper", () => {
      const q = build([
        paper("nyt-minor", "nytimes.com", hoursAgo(1)),
        paper("nyt-hormuz", "nytimes.com", hoursAgo(2), { coverage: 1 }),
      ]);
      expect(ids(q.feed)[0]).toBe("nyt-hormuz");
    });

    it("never gives a paper's place to an advice column or magazine piece", () => {
      const q = build([
        paper("nyt-advice", "nytimes.com", hoursAgo(1), {
          externalUrl: "https://www.nytimes.com/2026/12/05/magazine/ailing-mother-antidepressants.html",
          publicationName: "NYT Magazine",
          isOverflow: true,
        }),
        paper("wsj-news", "wsj.com", hoursAgo(6), { isOverflow: true }),
      ]);
      expect(ids(q.feed)).toEqual(["wsj-news"]);
    });

    it("stops treating a paper's story as front-page news after FRONT_PAGE_HOURS", () => {
      const q = build([paper("nyt-old", "nytimes.com", hoursAgo(FRONT_PAGE_HOURS + 1), { isOverflow: true })]);
      expect(ids(q.feed)).toEqual([]);
    });
  });

  describe("Continue reading", () => {
    const halfRead = (id: string, days: number) => item(id, "gmail", daysAgo(days));

    it("phases out half-read issues older than CONTINUE_READING_DAYS", () => {
      const q = build([halfRead("recent", 9), halfRead("stale", CONTINUE_READING_DAYS + 1)], {
        statusById: { recent: "in-progress", stale: "in-progress" },
      });
      expect(ids(q.continue)).toEqual(["recent"]);
      // Still in the Newsletters tab for sit-down reading.
      expect(ids(q.newsletters)).toContain("stale");
    });

    it("keeps only the newest few", () => {
      const many = Array.from({ length: MAX_CONTINUE_READING + 2 }, (_, i) => halfRead(`c-${i}`, 8 + i));
      const q = build(many, { statusById: Object.fromEntries(many.map((i) => [i.id, "in-progress" as const])) });
      expect(ids(q.continue)).toEqual(many.slice(0, MAX_CONTINUE_READING).map((i) => i.id));
    });
  });
});
