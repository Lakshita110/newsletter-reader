-- Data only: subscribe her to three feeds she asked for on 2026-11-30
-- ("can u just add them to the database"). There is no shell access to the
-- production database, so this one-time insert ships as a migration.
-- Idempotent: an existing source or subscription is left exactly as it is,
-- including one she has turned off. The feeds are fetched by the next cron
-- run or Today load, like any other source.

INSERT INTO "RssSource" ("id", "name", "rssUrl", "normalizedUrl", "siteUrl", "isActive", "createdAt", "updatedAt")
VALUES
  ('src_' || md5('https://simonwillison.net/atom/everything/'), 'Simon Willison''s Weblog',
   'https://simonwillison.net/atom/everything/', 'https://simonwillison.net/atom/everything/',
   'https://simonwillison.net/', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('src_' || md5('https://www.latent.space/feed'), 'Latent Space',
   'https://www.latent.space/feed', 'https://www.latent.space/feed',
   'https://www.latent.space/', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('src_' || md5('https://semianalysis.substack.com/feed'), 'SemiAnalysis',
   'https://semianalysis.substack.com/feed', 'https://semianalysis.substack.com/feed',
   'https://semianalysis.com/', true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- Simon Willison posts several short items a day: news-like, so it is ranked
-- ("tech"). The other two are long weekly pieces: "newsletter" puts them in
-- the Newsletters tab (lib/longform.ts).
INSERT INTO "UserRssSubscription" ("id", "userId", "rssSourceId", "isActive", "category", "createdAt", "updatedAt")
SELECT 'sub_' || md5(u."id" || s."normalizedUrl"), u."id", s."id", true, c.category, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "User" u
CROSS JOIN (VALUES
  ('https://simonwillison.net/atom/everything/', 'tech'),
  ('https://www.latent.space/feed', 'newsletter'),
  ('https://semianalysis.substack.com/feed', 'newsletter')
) AS c(url, category)
JOIN "RssSource" s ON s."normalizedUrl" = c.url
ON CONFLICT DO NOTHING;
