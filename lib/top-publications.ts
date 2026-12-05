/**
 * The major newsrooms whose front pages she wants in Today ("all the top
 * publications"). Matched on the story link's host, so it works whatever she
 * named the feed and for any section feed of the same paper.
 *
 * Why a fixed list rather than something learned: coverage (how many of her
 * sources run a story) only notices a headline once other outlets catch up,
 * and the AI ranker runs a few times a day. A front-page story from one of
 * these papers is news on its own, the moment its feed has it.
 */
const TOP_PUBLICATION_HOSTS: Array<[host: string, publication: string]> = [
  ["nytimes.com", "nytimes"],
  ["wsj.com", "wsj"],
  ["ft.com", "ft"],
  ["bloomberg.com", "bloomberg"],
  ["washingtonpost.com", "washingtonpost"],
  ["economist.com", "economist"],
  ["reuters.com", "reuters"],
  ["apnews.com", "apnews"],
  // One newsroom, two domains.
  ["bbc.co.uk", "bbc"],
  ["bbc.com", "bbc"],
  ["theguardian.com", "guardian"],
];

/** The newsroom a link belongs to (e.g. "nytimes"), or null when it's not one of the top publications. */
export function topPublicationOf(url: string | undefined | null): string | null {
  if (!url) return null;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    // Not a URL (some feeds put a guid in the link field): not a top publication.
    return null;
  }
  return TOP_PUBLICATION_HOSTS.find(([top]) => host === top || host.endsWith(`.${top}`))?.[1] ?? null;
}

/**
 * Sections of a paper that aren't the day's news: advice columns, magazine
 * features, opinion, lifestyle. A story from these must not take a paper's
 * front-page place (she flagged an NYT Magazine advice column leading Today).
 * Matched on the link's path, plus the feed's own name for section feeds
 * like "NYT Magazine" whose links don't always say so.
 */
const LIGHT_PATH_SEGMENTS = new Set([
  "magazine",
  "t-magazine",
  "style",
  "well",
  "opinion",
  "commentisfree",
  "arts",
  "books",
  "food",
  "dining",
  "travel",
  "realestate",
  "fashion",
  "lifestyle",
  "lifeandstyle",
  "life-arts",
  "crosswords",
  "games",
  "podcasts",
  "howtospendit",
]);
const LIGHT_FEED_NAME = /\b(magazine|style|opinion|well|food|cooking|travel|books|arts|lifestyle|culture)\b/i;

export function isLightSection(url: string | undefined | null, feedName?: string | null): boolean {
  if (feedName && LIGHT_FEED_NAME.test(feedName)) return true;
  if (!url) return false;
  let path: string;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return false;
  }
  return path.split("/").some((segment) => LIGHT_PATH_SEGMENTS.has(segment));
}
