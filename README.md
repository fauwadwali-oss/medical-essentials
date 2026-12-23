# Mastering Essentials

Urdu-first website for the [@MasteringEssentials](https://www.youtube.com/channel/UC8Ux9uG3hYIjKdym7mD-8GA) YouTube channel: short, practical everyday-health videos for families, plus the earlier public-health and healthcare-management lessons for students.

Live at https://www.masteringessentials.com (Cloudflare Pages).

## How it works

A static site with no database and no runtime costs. Everything is generated from JSON in `data/`:

| File | What it holds | Maintained by |
| --- | --- | --- |
| `data/shorts.json` | Every public video: id, title, track, format, date, duration | `scripts/refresh-catalog.mjs` |
| `data/video-meta.json` | Description, views, date, duration per video | `scripts/refresh-catalog.mjs` |
| `data/health-topics.json` | Everyday-health topics and which videos belong to each | by hand, plus `refresh-catalog.mjs` |
| `data/upcoming.json` | Topic, slug and Roman Urdu for scheduled videos, keyed by YouTube title | by hand, one batch at a time |
| `data/learning.json` | Student topics (MPH, MHA/MBA) and the two ordered starter paths | by hand |
| `data/category-review.json` | Reviewed track (HEALTH / MPH / MHA_MBA) for older videos | by hand |
| `data/video-slugs.json` | Readable URL slug per video, plus Roman Urdu title and summary for health videos, and an optional `title` that replaces a broken YouTube title | by hand |
| `assets/og/<id>.jpg` | 1200x630 link-preview card per health video (WhatsApp, Facebook) | `scripts/make-share-cards.mjs` |
| `site.config.json` | `gaMeasurementId` for Google Analytics 4 (empty = no analytics) | by hand |

`scripts/build-site.mjs` turns that into `dist/`:

- `/` home: search, topic cards, most-watched, latest, student section
- `/topics/<slug>/` one page per topic
- `/learn/mph/`, `/learn/mhamba/` ordered starter paths
- `/videos/` searchable, filterable library of every video
- `/videos/<slug>/` a watch page per video, with the description, Roman Urdu summary, WhatsApp/share buttons, related videos and `VideoObject` structured data. A video with no slug yet lives at `/videos/<id>/`; once it has one, the build adds a 301 from the id URL
- `sitemap.xml` (with Google video extension), `_redirects` for old URLs, `404.html`

`scripts/validate-site.py` checks the build (links, one H1 per page, canonicals, JSON-LD, sitemap coverage).

## Local preview

```bash
node scripts/build-site.mjs && python3 scripts/validate-site.py
```

```bash
python3 -m http.server 8799 --directory dist
```

## Keeping the video library current

`.github/workflows/refresh-shorts.yml` runs daily (and on demand). It calls the YouTube Data API, rewrites the two catalog files, commits if anything changed, and redeploys. It costs nothing: about 10 quota units per run against the free 10,000/day.

It needs either `YOUTUBE_API_KEY`, or the OAuth trio `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN`, as GitHub secrets.

New uploads default to the HEALTH track. When a video goes public, the job looks up its YouTube title in `data/upcoming.json` and moves the prepared topic, slug and Roman Urdu text into `health-topics.json` and `video-slugs.json`. **When you schedule a new batch, add its titles to `data/upcoming.json`**: `"exact YouTube title": { "topic", "slug", "roman", "romanSummary" }`. Videos that were not prepared still appear in "latest" and the library, and the job lists them as a warning.

A video that is no longer public is left out of the site, and its old address goes to its topic. It returns by itself if it is made public again. If more than 20 vanish at once the job stops without saving.

For a video that was not prepared, add by hand:

- **A topic**: its id in the right list in `data/health-topics.json`.
- **A slug** in `data/video-slugs.json`: Roman Urdu for health videos (`bachon-ka-bukhar`), English for student lessons. Health entries also get `roman` (the title in Roman Urdu) and `romanSummary` (one or two sentences that say only what the video and its description say). **Never change a slug once it is live**: the old address would break.

Every new video also needs **a share card**: `node scripts/make-share-cards.mjs` draws the missing ones (Mac only: headless Chrome plus `sips`), then commit `assets/og/`. Until then the page uses the YouTube thumbnail as its preview.

## Deployment

Every push to `main` runs `.github/workflows/deploy-cloudflare-pages.yml`: build, validate, `wrangler pages deploy dist` to the `medical-essentials` project, and attach `masteringessentials.com` + `www.masteringessentials.com`.

Required secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.

The canonical host is `www.masteringessentials.com`. The bare domain should 301 to it with a Cloudflare Redirect Rule (Pages `_redirects` cannot redirect by hostname).

## Analytics

Put the GA4 measurement ID (`G-XXXXXXX`) in `site.config.json`. The site then sends page views plus `video_play`, `search`, `select_content` (library filters) and `subscribe_click` events.
