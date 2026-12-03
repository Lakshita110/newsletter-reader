import type { FeedReadStatus, InboxItem } from "@/app/lib/feed-types";
import { matchInterests } from "@/lib/interests";

export type QueueSection = "continue" | "feed" | "more" | "covered" | "newsletters" | "saved";

export type QueueInput = {
  items: InboxItem[];
  statusById: Record<string, FeedReadStatus>;
  savedById: Record<string, boolean>;
  /** Story ids the ranker picked for today, best first. */
  recommendedIds: string[];
  now?: Date;
};

export type TodayQueue = Record<QueueSection, InboxItem[]>;

/**
 * Unread newsletters this recent are mixed into Today's feed (newest
 * TODAY_NEWSLETTER_SLOTS of them). A week, not two days: Stratechery and The
 * Pragmatic Engineer skip days (holidays especially), and a two-day window
 * made her paid subscriptions vanish from Today while still unread.
 */
export const FEED_NEWSLETTER_HOURS = 7 * 24;
/** The Newsletters tab keeps unread issues this long, for sit-down reading. */
export const NEWSLETTER_WINDOW_DAYS = 30;
/** RSS stories the ranker didn't pick are capped, so the list stays finishable. */
export const MAX_UNPICKED_STORIES = 12;
/** How many stories are ordered by coverage (how many sources run them) before ranker order takes over. */
export const TOP_STORIES_FIRST = 5;
/**
 * Today is a top 10, glanced at and finished: news and newsletters together.
 * Stories past it fold under "More stories" (one tap away, never dropped);
 * newsletters past it wait in the Newsletters tab.
 */
export const TODAY_LIMIT = 10;
/** No single outlet (a busy NYT or TechCrunch feed) takes more than this many of Today's stories. */
export const MAX_STORIES_PER_SOURCE = 3;
/**
 * Newsletter slots in the top 10, so news always gets most of it. On a slow
 * news day stories leave room unused, and more newsletters fill it.
 */
export const TODAY_NEWSLETTER_SLOTS = 4;

/** Email newsletters and posts from newsletter-style RSS feeds are read the same way. */
export function isNewsletter(item: InboxItem): boolean {
  return item.sourceKind === "gmail" || Boolean(item.longform);
}

/**
 * Build the two reading views from one pass over her items.
 *
 * Today ("feed") is one top-10 list to glance at: the day's best stories and
 * the last week's newest unread newsletters, newest first, with important stories
 * allowed to rise a few hours (importanceBoostHours). Which stories make it
 * in is decided by importance: the most widely covered and the ranker's
 * picks, with MAX_STORIES_PER_SOURCE per outlet; the rest fold under "More
 * stories". Up to TODAY_NEWSLETTER_SLOTS of the ten go to newsletters; every
 * newsletter stays in the Newsletters tab.
 *
 * Newsletters is the long-form view: every unfinished issue from the last month,
 * newest first, for when she has time to sit down and read.
 *
 * - Opened items stay in place until she marks them done or saves them. Only
 *   a half-read newsletter that has aged out of the feed shows in "Continue
 *   reading", below the feed.
 * - Unpicked stories a newsletter already covered are folded, not dropped.
 * - Saved is its own tab and never auto-expires.
 */
export function buildTodayQueue({
  items,
  statusById,
  savedById,
  recommendedIds,
  now = new Date(),
}: QueueInput): TodayQueue {
  const newsletterCutoff = now.getTime() - NEWSLETTER_WINDOW_DAYS * 86_400_000;
  const feedCutoff = now.getTime() - FEED_NEWSLETTER_HOURS * 3_600_000;
  const time = (item: InboxItem) => new Date(item.date).getTime() || 0;
  const rank = new Map(recommendedIds.map((id, i) => [id, i]));

  const queue: TodayQueue = { continue: [], feed: [], more: [], covered: [], newsletters: [], saved: [] };
  const picked: InboxItem[] = [];
  const unpicked: InboxItem[] = [];
  const seen = new Set<string>();
  const inProgress: InboxItem[] = [];

  for (const item of [...items].sort((a, b) => time(b) - time(a))) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    // A hidden duplicate copy counts too: finishing either copy finishes the issue.
    const copies = [item.id, ...(item.duplicateIds ?? [])];
    const status = statusOf(copies, statusById);
    if (copies.some((id) => savedById[id])) {
      queue.saved.push(item);
      continue;
    }
    if (status === "read") continue;
    // Opening an item doesn't move it: it stays where it was (with an
    // in-progress dot) until she marks it done or saves it. Only items that
    // no longer have a place in Today land in "Continue reading" below.
    if (status === "in-progress") inProgress.push(item);
    if (isNewsletter(item)) {
      if (time(item) >= newsletterCutoff) queue.newsletters.push(item);
    } else if (rank.has(item.id)) picked.push(item);
    else if (item.sourceKind === "rss" && !item.isOverflow) unpicked.push(item);
  }

  picked.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  // Stories the ranker didn't pick (or hasn't seen yet): the day's big news
  // first, then ones on her interests, then newest. Big news has to come
  // before interests: otherwise a burst of AI posts filled the 12 places and a
  // breaking headline carried by several outlets was cut. The sort is stable,
  // so ties keep newest-first order.
  const extras = [...unpicked]
    .sort((a, b) => Number(isMajorNews(b)) - Number(isMajorNews(a)) || interestCount(b) - interestCount(a))
    .slice(0, MAX_UNPICKED_STORIES);
  // The ranker's picks are always shown, even if a newsletter touched on the
  // same news. Only unpicked extras get folded.
  const lead = [...picked, ...extras.filter((item) => !item.coveredBy)];
  // The most widely covered stories lead, but one version of each: three
  // outlets on the same news count once (the best-ranked version wins).
  const top: InboxItem[] = [];
  for (const { item } of lead
    .map((item, order) => ({ item, order }))
    .sort((a, b) => (b.item.coverage ?? 0) - (a.item.coverage ?? 0) || a.order - b.order)) {
    if (top.length >= TOP_STORIES_FIRST) break;
    if (!isSameStoryAsAny(item, top)) top.push(item);
  }
  const topIds = new Set(top.map((item) => item.id));
  const stories = [...top, ...picked.filter((item) => !topIds.has(item.id))];
  for (const item of extras) {
    if (topIds.has(item.id)) continue;
    if (item.coveredBy) queue.covered.push(item);
    else stories.push(item);
  }

  // The top 10: up to TODAY_NEWSLETTER_SLOTS of the newest newsletters, the
  // best stories in the rest (a few per outlet), the remaining stories folded.
  const recentNewsletters = queue.newsletters.filter((item) => time(item) >= feedCutoff);
  const storyLimit = TODAY_LIMIT - Math.min(recentNewsletters.length, TODAY_NEWSLETTER_SLOTS);
  const shown: InboxItem[] = [];
  const perSource = new Map<string, number>();
  for (const item of stories) {
    const used = perSource.get(item.publicationKey) ?? 0;
    // Another outlet's version of a story already shown goes to "More stories".
    if (shown.length < storyLimit && used < MAX_STORIES_PER_SOURCE && !isSameStoryAsAny(item, shown)) {
      shown.push(item);
      perSource.set(item.publicationKey, used + 1);
    } else {
      queue.more.push(item);
    }
  }

  const shownNewsletters = recentNewsletters.slice(0, TODAY_LIMIT - shown.length);
  // Mostly chronological: newest first, with important stories allowed to
  // rise a few hours ahead of their publish time (see importanceBoostHours).
  const effective = (item: InboxItem) => time(item) + importanceBoostHours(item, rank.get(item.id)) * 3_600_000;
  const byEffectiveTime = (a: InboxItem, b: InboxItem) => effective(b) - effective(a);
  queue.feed = [...shown, ...shownNewsletters].sort(byEffectiveTime);
  queue.more.sort(byEffectiveTime);

  const placed = new Set([...queue.feed, ...queue.more, ...queue.covered].map((item) => item.id));
  // Only newsletters wait in "Continue reading". A story she opened went to
  // the publisher's site and was read there; once it ages out of Today it
  // shouldn't come back as days-old news.
  queue.continue = inProgress.filter((item) => !placed.has(item.id) && isNewsletter(item));
  return queue;
}

/** True when `item` is another outlet's version of one of `shown` (lib/story-buzz). */
function isSameStoryAsAny(item: InboxItem, shown: InboxItem[]): boolean {
  const same = item.sameStoryIds;
  if (!same || same.length === 0) return false;
  return shown.some((other) => same.includes(other.id));
}

/** Not finished and not saved (counting duplicate copies): still belongs in Today/Newsletters. */
export function isOpenItem(
  item: InboxItem,
  statusById: Record<string, FeedReadStatus>,
  savedById: Record<string, boolean>
): boolean {
  const copies = [item.id, ...(item.duplicateIds ?? [])];
  return statusOf(copies, statusById) !== "read" && !copies.some((id) => savedById[id]);
}

/** The furthest-along status of any copy: read beats in progress beats unread. */
function statusOf(ids: string[], statusById: Record<string, FeedReadStatus>): FeedReadStatus {
  const statuses = ids.map((id) => statusById[id]);
  if (statuses.includes("read")) return "read";
  if (statuses.includes("in-progress")) return "in-progress";
  return "unread";
}

/** Most hours an important story can be moved ahead of its publish time. */
export const MAX_IMPORTANCE_BOOST_HOURS = 10;

/**
 * How many hours earlier than its real time a story is treated as, so Today
 * reads newest-first but big news isn't buried under minor fresh items.
 * Coverage (how many of her sources run it) counts most: +2h per extra
 * source, up to 3. The ranker's top 5 picks get +2h, the rest of its top 12
 * +1h, and stories on her interests +2h or +3h. Newsletters are purely
 * chronological.
 */
export function importanceBoostHours(item: InboxItem, rankIndex: number | undefined): number {
  if (isNewsletter(item)) return 0;
  const coverage = Math.min(item.coverage ?? 0, 3) * 2;
  const ranked = rankIndex === undefined ? 0 : rankIndex < 5 ? 2 : rankIndex < 12 ? 1 : 0;
  // Her interests (lib/interests): +2h for one matching topic, +3h for more.
  const topics = interestCount(item);
  const interest = topics === 0 ? 0 : topics === 1 ? 2 : 3;
  return Math.min(coverage + ranked + interest, MAX_IMPORTANCE_BOOST_HOURS);
}

/** Other outlets that must carry a story for it to count as the day's big news. */
export const MAJOR_NEWS_COVERAGE = 2;

/** Several of her outlets run it: the kind of headline that should never wait for the next ranking run. */
export function isMajorNews(item: InboxItem): boolean {
  return !isNewsletter(item) && (item.coverage ?? 0) >= MAJOR_NEWS_COVERAGE;
}

/** How many of her interest topics a story matches (headline + teaser). */
export function interestCount(item: InboxItem): number {
  return matchInterests(`${item.subject} ${item.snippet ?? ""}`).length;
}

/** Reading order used for "Done → next" inside the reader, per tab. */
export function readingOrder(queue: TodayQueue, tab: "today" | "newsletters" | "saved"): InboxItem[] {
  if (tab === "saved") return queue.saved;
  if (tab === "newsletters") return queue.newsletters;
  // Folded "More stories" are left out: they don't count toward "N to read" or Mark all read.
  return [...queue.feed, ...queue.continue];
}
