import { extractEntities } from "@/lib/coverage";

/**
 * "How big is this story today?" = how many of her other sources are running
 * the same story. Wire-level news (a market sell-off, NATO membership talks)
 * shows up across FT, WSJ, NYT and the Economist at once; a quirky feature
 * shows up in one place. The ranker gets this count as `coverage=N` and is
 * told to put the most widely covered stories near the top, which is what a
 * front page editor does.
 *
 * Deterministic and cheap on purpose: it runs on every ranking, needs no
 * model call, and its matches can be explained.
 *
 * Two stories match when they share at least two names (people, companies,
 * countries) in their headlines, or at least three distinctive content
 * words across headline and teaser. The content-word path catches
 * name-less headlines like "Stocks tumble as bond yields jump".
 */

const STOP = new Set(
  (
    "about after again against amid also because been before being between both could does doing during each from " +
    "further have having here into just more most other over same should some such than that their them then there " +
    "these they this those through under until very were what when where which while will with would year years week " +
    "says said told according report reports today first last make made many much news latest update live analysis " +
    "opinion inside could your what's it's new"
  ).split(" ")
);

function contentWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 4 || STOP.has(raw) || /^\d+$/.test(raw)) continue;
    // Light stemming so "stocks"/"stock" and "tumbled"/"tumble" meet.
    out.add(raw.replace(/(ing|ed|es|s)$/, ""));
  }
  return out;
}

/**
 * Capitalized content words anywhere in headline + teaser: names in practice
 * ("Nvidia", "Huang", "Washington"), including ones extractEntities misses
 * because they sit in the teaser or after a possessive ("Nvidia's Huang").
 */
function capitalWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.match(/\b[A-Z][a-zA-Z]{3,}/g) ?? []) {
    const word = raw.toLowerCase();
    if (!STOP.has(word)) out.add(word.replace(/(ing|ed|es|s)$/, ""));
  }
  return out;
}

type StoryInput = { id: string; sourceName: string; title: string; snippet?: string | null };

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const shared = overlap(a, b);
  return shared / (a.size + b.size - shared);
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
}

/**
 * For each story id, the ids of other stories that match it (same story from
 * a different source). Today shows one of each group; see app/today/lib/queue.
 */
export function findSameStories(stories: StoryInput[], { loose = false } = {}): Map<string, string[]> {
  const prepared = stories.map((s) => ({
    ...s,
    source: s.sourceName.trim().toLowerCase(),
    names: new Set(extractEntities(s.title).map((e) => e.toLowerCase())),
    words: contentWords(`${s.title} ${(s.snippet ?? "").slice(0, 200)}`),
    titleWords: contentWords(s.title),
    capitals: loose ? capitalWords(`${s.title} ${(s.snippet ?? "").slice(0, 200)}`) : new Set<string>(),
  }));
  const same = new Map<string, string[]>();
  for (const story of prepared) {
    const ids: string[] = [];
    for (const other of prepared) {
      if (other.id === story.id) continue;
      if (other.source === story.source) {
        // One outlet re-running a story under a tweaked headline (a live
        // blog's updates, a rewrite) is the same story too, but only in
        // loose mode, and only when the headlines nearly match.
        if (loose && jaccard(story.titleWords, other.titleWords) >= 0.6) ids.push(other.id);
        continue;
      }
      const strict = overlap(story.names, other.names) >= 2 || overlap(story.words, other.words) >= 3;
      // Loose (used to show one version per story, not for coverage counts):
      // two shared names anywhere also match, e.g. FT's "Nvidia's Huang heads
      // to Washington" and NYT's "Jensen Huang in the Hot Seat ... Nvidia's".
      if (strict || (loose && overlap(story.capitals, other.capitals) >= 2)) ids.push(other.id);
    }
    same.set(story.id, ids);
  }
  return same;
}

/** For each story id, the number of *other* sources carrying a matching story. */
export function countSourceCoverage(stories: StoryInput[]): Map<string, number> {
  const bySource = new Map(stories.map((s) => [s.id, s.sourceName.trim().toLowerCase()]));
  const coverage = new Map<string, number>();
  for (const [id, others] of findSameStories(stories)) {
    coverage.set(id, new Set(others.map((other) => bySource.get(other))).size);
  }
  return coverage;
}
