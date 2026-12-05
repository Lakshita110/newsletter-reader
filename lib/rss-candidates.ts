import { longformSourceIds } from "@/lib/longform";
import { isLightSection } from "@/lib/top-publications";
import { prisma } from "@/lib/prisma";
import { normalizeRssCategory } from "@/lib/rss-categories";
import { countSourceCoverage, findSameStories } from "@/lib/story-buzz";
import {
  buildRssArticleDedupKey,
  dedupeByArticleKey,
  extractImageUrlFromHtml,
  getRssDailyTargetCap,
} from "@/lib/rss-helpers";

/**
 * A feed row as rendered by the inbox. Also used for Gmail newsletter items,
 * which is why the shape carries mail-only fields (subject/from/date). RSS
 * candidates fill it from `RssItem`.
 */
export type FeedItem = {
  id: string;
  sourceId?: string;
  sourceKind: "gmail" | "rss" | "web";
  subject: string;
  from: string;
  date: string;
  snippet: string;
  publicationName: string;
  publicationKey: string;
  category?: string;
  isOverflow?: boolean;
  externalUrl?: string;
  imageUrl?: string;
  /** How many of her other sources run the same story (RSS only, lib/story-buzz.ts). */
  coverage?: number;
  /** Other stories in the pool about the same news, from other sources (lib/story-buzz). */
  sameStoryIds?: string[];
  /** Set when a recent newsletter already covered this story (see lib/coverage.ts). */
  coveredBy?: { byId: string; publicationName: string; subject: string; matched: string[] };
  /** Estimated minutes to read (newsletters only, lib/read-time.ts). */
  readMinutes?: number;
  /** An RSS post from a newsletter-style feed: shown with newsletters, never ranked (lib/longform.ts). */
  longform?: boolean;
  /** Other copies of the same newsletter issue (another mailbox or sender address), hidden. */
  duplicateIds?: string[];
};

type RssItemRow = {
  id: string;
  title: string;
  author: string | null;
  link: string | null;
  imageUrl: string | null;
  htmlRaw: string | null;
  snippet: string | null;
  publishedAt: Date | null;
  createdAt: Date;
};

/** Map a stored RssItem row to the FeedItem shape every feed endpoint returns. */
export function toFeedItem(item: RssItemRow, source: { id: string; name: string }, category?: string | null): FeedItem {
  return {
    id: `rss:${item.id}`,
    sourceId: source.id,
    sourceKind: "rss",
    subject: item.title,
    from: item.author ?? source.name,
    date: (item.publishedAt ?? item.createdAt).toISOString(),
    snippet: item.snippet ?? "",
    publicationName: source.name,
    publicationKey: `rss:${source.id}`,
    category: normalizeRssCategory(category ?? "") ?? "other",
    isOverflow: false,
    externalUrl: item.link ?? undefined,
    imageUrl: item.imageUrl ?? extractImageUrlFromHtml(item.htmlRaw),
  };
}

/**
 * One RSS article in ranking form: the raw item fields the ranker/eval needs,
 * plus the pre-built `feedItem` the inbox renders and a precomputed sort key.
 */
export type RankingCandidate = {
  sourceId: string;
  sourceName: string;
  dedupKey: string;
  item: {
    title: string;
    snippet: string | null;
    author: string | null;
    publishedAt: Date | null;
    createdAt: Date;
  };
  feedItem: FeedItem;
  sortTimeMs: number;
};

/** The compact item shape handed to the AI ranker / eval / snapshot. */
export type AiRankItem = {
  id: string;
  title: string;
  snippet: string;
  author: string | null;
  sourceName: string;
  publishedAtIso: string;
  /** How many of her other sources run the same story today (lib/story-buzz.ts). */
  coverage?: number;
  /** An advice column, magazine, opinion or lifestyle piece (lib/top-publications). */
  light?: boolean;
};

export type RankingCandidateSet = {
  /** Every RSS candidate before read-filtering/dedupe — the inbox `visible` list. */
  allCandidates: RankingCandidate[];
  /** Unread, deduped, recency sorted — the ranking input pool. */
  sortedFallback: RankingCandidate[];
  /** `sortedFallback` mapped to the ranker/snapshot shape. */
  aiItems: AiRankItem[];
  /** Per-day cap given the pool size (and optional per-user override). */
  totalCap: number;
};

/**
 * Build the daily RSS ranking candidate pool for a user.
 *
 * This is the single source of truth for the "subscriptions in the last 24h ->
 * strip read items -> dedupe -> sort -> cap" pipeline that both the inbox
 * request path and the refresh cron rank over. Keeping it in one place matters
 * because the inbox fingerprints its ranking snapshot over `aiItems` (id +
 * order): if the two call sites ever built candidates differently, every
 * cached snapshot would look stale and re-rank on load.
 */
export async function buildRankingCandidates(params: {
  userId: string;
  now?: Date;
  /** Per-user cap override (inbox). Omit to use the env default. */
  recommendationCap?: number | null;
}): Promise<RankingCandidateSet> {
  const { userId, recommendationCap } = params;
  const now = params.now ?? new Date();
  const rollingCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const subscriptions = await prisma.userRssSubscription.findMany({
    where: { userId, isActive: true },
    include: {
      source: {
        include: {
          items: {
            where: {
              OR: [
                { publishedAt: { gte: rollingCutoff } },
                { AND: [{ publishedAt: null }, { createdAt: { gte: rollingCutoff } }] },
              ],
            },
            orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
            take: 300,
          },
        },
      },
    },
  });

  // Newsletter-style feeds are not news: they're served by getLongformRssFeed
  // and never enter the ranking pool (lib/longform.ts).
  const longform = await longformSourceIds(subscriptions, now);

  const allCandidates: RankingCandidate[] = [];
  for (const sub of subscriptions) {
    if (longform.has(sub.rssSourceId)) continue;
    for (const item of sub.source.items) {
      const feedItem = toFeedItem(item, sub.source, sub.category);
      allCandidates.push({
        sourceId: sub.source.id,
        sourceName: sub.source.name,
        dedupKey: buildRssArticleDedupKey({
          externalUrl: item.link,
          title: item.title,
          snippet: item.snippet ?? "",
        }),
        item: {
          title: item.title,
          snippet: item.snippet ?? null,
          author: item.author ?? null,
          publishedAt: item.publishedAt ?? null,
          createdAt: item.createdAt,
        },
        feedItem,
        sortTimeMs: item.publishedAt?.getTime() ?? item.createdAt.getTime(),
      });
    }
  }

  const candidateIds = allCandidates.map((candidate) => candidate.feedItem.id);
  const [readRows, newsletterKeys] = await Promise.all([
    candidateIds.length === 0
      ? []
      : prisma.messageReadStat.findMany({
          where: {
            userId,
            messageExternalId: { in: candidateIds },
            OR: [{ completedAt: { not: null } }, { completionPct: { gte: 99 } }],
          },
          select: { messageExternalId: true },
        }),
    newsletterDedupKeys(userId, now),
  ]);
  const readIdSet = new Set(readRows.map((row) => row.messageExternalId));
  // Newsletters aren't ranked (Today always shows them first), but a Substack
  // that also arrives through its RSS feed must not show up twice: keep the
  // email copy, which has the full (including paid) post.
  const unreadCandidates = allCandidates.filter(
    (candidate) =>
      !readIdSet.has(candidate.feedItem.id) &&
      !newsletterKeys.has(candidate.dedupKey) &&
      !newsletterKeys.has(headlineKey(candidate.item.title))
  );
  const dedupedCandidates = dedupeByArticleKey(unreadCandidates, (candidate) => candidate.sortTimeMs);
  const sortedFallback = [...dedupedCandidates].sort((a, b) => b.sortTimeMs - a.sortTimeMs);

  const storyInputs = sortedFallback.map((c) => ({
    id: c.feedItem.id,
    sourceName: c.sourceName,
    title: c.item.title,
    snippet: c.item.snippet,
  }));
  const coverage = countSourceCoverage(storyInputs);
  const sameStories = findSameStories(storyInputs, { loose: true });
  for (const candidate of sortedFallback) {
    candidate.feedItem.coverage = coverage.get(candidate.feedItem.id) ?? 0;
    const same = sameStories.get(candidate.feedItem.id) ?? [];
    if (same.length > 0) candidate.feedItem.sameStoryIds = same;
  }
  const aiItems: AiRankItem[] = sortedFallback.map((candidate) => ({
    id: candidate.feedItem.id,
    title: candidate.item.title,
    snippet: candidate.item.snippet ?? "",
    author: candidate.item.author ?? null,
    sourceName: candidate.sourceName,
    publishedAtIso: (candidate.item.publishedAt ?? candidate.item.createdAt).toISOString(),
    coverage: coverage.get(candidate.feedItem.id) ?? 0,
    light: isLightSection(candidate.feedItem.externalUrl, candidate.sourceName),
  }));

  const totalCap = getRssDailyTargetCap(sortedFallback.length, recommendationCap);

  return { allCandidates, sortedFallback, aiItems, totalCap };
}

/** Newsletter issues this recent are checked for RSS duplicates of the same post. */
const NEWSLETTER_DEDUP_DAYS = 7;

/**
 * Key for matching a post to its email copy by headline. The web link alone
 * missed some (Import AI showed twice): the link found in an email can be a
 * tracking or app redirect that never equals the feed's link.
 */
export function headlineKey(title: string): string {
  return `title:${title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()}`;
}

async function newsletterDedupKeys(userId: string, now: Date): Promise<Set<string>> {
  const issues = await prisma.newsletterIssue.findMany({
    where: {
      userId,
      receivedAt: { gte: new Date(now.getTime() - NEWSLETTER_DEDUP_DAYS * 86_400_000) },
    },
    select: { webUrl: true, subject: true },
  });
  const keys = new Set<string>();
  for (const issue of issues) {
    if (issue.webUrl) keys.add(buildRssArticleDedupKey({ externalUrl: issue.webUrl }));
    // A short or generic subject ("Weekly update") could match an unrelated post.
    if (issue.subject.length >= 20) keys.add(headlineKey(issue.subject));
  }
  return keys;
}

/** Long-form RSS posts stay this long, like email newsletters in the Newsletters tab. */
const LONGFORM_DAYS = 30;
const LONGFORM_PER_SOURCE = 20;

/**
 * Posts from her newsletter-style RSS feeds (see lib/longform.ts), shaped like
 * newsletters: flagged `longform`, never ranked, kept for 30 days. Already
 * read ones are filtered by Today like any other item.
 */
export async function getLongformRssFeed(userId: string, now = new Date()): Promise<FeedItem[]> {
  const subscriptions = await prisma.userRssSubscription.findMany({
    where: { userId, isActive: true },
    select: { rssSourceId: true, category: true, source: { select: { id: true, name: true, rssUrl: true } } },
  });
  const longform = await longformSourceIds(subscriptions, now);
  if (longform.size === 0) return [];
  const since = new Date(now.getTime() - LONGFORM_DAYS * 24 * 60 * 60 * 1000);
  // While a newsletter still also arrives by email, keep the email copy (it has the full post).
  const emailCopies = await newsletterDedupKeys(userId, now);
  const items: FeedItem[] = [];
  for (const sub of subscriptions.filter((s) => longform.has(s.rssSourceId))) {
    const rows = await prisma.rssItem.findMany({
      where: {
        rssSourceId: sub.rssSourceId,
        OR: [{ publishedAt: { gte: since } }, { AND: [{ publishedAt: null }, { createdAt: { gte: since } }] }],
      },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: LONGFORM_PER_SOURCE,
    });
    for (const row of rows) {
      const key = buildRssArticleDedupKey({ externalUrl: row.link, title: row.title, snippet: row.snippet ?? "" });
      if (emailCopies.has(key) || emailCopies.has(headlineKey(row.title))) continue;
      items.push({ ...toFeedItem(row, sub.source, sub.category), longform: true });
    }
  }
  return items;
}
