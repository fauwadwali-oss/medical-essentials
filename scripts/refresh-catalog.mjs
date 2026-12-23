// Refreshes data/shorts.json + data/video-meta.json from the YouTube Data API.
// Auth: YOUTUBE_API_KEY, or an OAuth refresh token (YT_CLIENT_ID, YT_CLIENT_SECRET,
// YT_REFRESH_TOKEN). Free: ~10 quota units per run against a 10,000/day allowance.
//
// New uploads get their track from data/category-review.json when reviewed there,
// otherwise HEALTH (everything the channel publishes now is everyday health).
// New videos listed in data/upcoming.json (keyed by their exact YouTube title) get their
// topic, readable address and Roman Urdu text from there on the day they go public.
// Anything else still shows up in "latest" and the library, without a topic.
import { readFile, writeFile } from "node:fs/promises";
import { cleanTitle } from "./titles.mjs";

const CHANNEL_ID = process.env.CHANNEL_ID || "UC8Ux9uG3hYIjKdym7mD-8GA";
const API = "https://www.googleapis.com/youtube/v3";

async function authHeaders() {
  if (process.env.YOUTUBE_API_KEY) return { key: process.env.YOUTUBE_API_KEY };
  const { YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN } = process.env;
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) {
    throw new Error("Set YOUTUBE_API_KEY or YT_CLIENT_ID/YT_CLIENT_SECRET/YT_REFRESH_TOKEN.");
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: YT_CLIENT_ID,
      client_secret: YT_CLIENT_SECRET,
      refresh_token: YT_REFRESH_TOKEN,
      grant_type: "refresh_token"
    })
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`OAuth refresh failed: ${body.error || res.status}`);
  return { token: body.access_token };
}

const auth = await authHeaders();

async function api(path, params) {
  const url = new URL(`${API}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = {};
  if (auth.key) url.searchParams.set("key", auth.key);
  else headers.Authorization = `Bearer ${auth.token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`YouTube API ${path} ${res.status}: ${await res.text()}`);
  return res.json();
}

function seconds(iso) {
  const m = String(iso).match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return 0;
  const [, d, h, min, s] = m.map(Number);
  return (d || 0) * 86400 + (h || 0) * 3600 + (min || 0) * 60 + (s || 0);
}

// 1. Every public upload, newest first.
const uploads = `UU${CHANNEL_ID.slice(2)}`;
const ids = [];
let pageToken = "";
do {
  const page = await api("playlistItems", {
    part: "contentDetails",
    playlistId: uploads,
    maxResults: 50,
    ...(pageToken ? { pageToken } : {})
  });
  for (const item of page.items) ids.push(item.contentDetails.videoId);
  pageToken = page.nextPageToken || "";
} while (pageToken);

// YouTube's uploads list sometimes leaves out a video that is still public, so ask about
// every video we already had. Private and deleted ones are dropped in step 2.
const catalog = JSON.parse(await readFile("data/shorts.json", "utf8"));
const known = Object.keys(JSON.parse(await readFile("data/video-slugs.json", "utf8")));
for (const id of new Set([...catalog.shorts.map(v => v.youtube_id), ...known])) if (!ids.includes(id)) ids.push(id);

// 2. Details for each.
const meta = {};
for (let i = 0; i < ids.length; i += 50) {
  const page = await api("videos", {
    part: "snippet,contentDetails,statistics,status,player",
    id: ids.slice(i, i + 50).join(","),
    maxHeight: 1280
  });
  for (const v of page.items) {
    if (v.status.privacyStatus !== "public") continue;
    const thumbs = v.snippet.thumbnails || {};
    meta[v.id] = {
      vertical: Number(v.player?.embedHeight) > Number(v.player?.embedWidth),
      thumbnail: ["maxres", "standard", "high"].find(size => thumbs[size]) || "high",
      title: v.snippet.title.trim(),
      published_at: v.snippet.publishedAt,
      duration_seconds: seconds(v.contentDetails.duration),
      views: Number(v.statistics.viewCount || 0),
      description: v.snippet.description || ""
    };
  }
}

// 3. Merge into the catalog.
const review = JSON.parse(await readFile("data/category-review.json", "utf8")).videos;
const previous = new Map(catalog.shorts.map(v => [v.youtube_id, v]));
const videos = Object.entries(meta)
  .sort(([, a], [, b]) => b.published_at.localeCompare(a.published_at))
  .map(([id, m]) => {
    const old = previous.get(id) || {};
    // A Short is vertical and at most three minutes; anything else is a regular video.
    const short = m.vertical && m.duration_seconds <= 180;
    return {
      youtube_id: id,
      title: m.title,
      url: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
      track: review[id]?.track || old.track || "HEALTH",
      format: short ? "short" : "video",
      vertical: m.vertical,
      published_at: m.published_at,
      duration_seconds: m.duration_seconds
    };
  });

const added = videos.filter(v => !previous.has(v.youtube_id));
const removed = [...previous.keys()].filter(id => !meta[id]);
// A handful going private is normal; dozens at once means YouTube sent us a partial list.
if (removed.length > 20) throw new Error(`${removed.length} videos vanished at once; not saving the catalog. Check the channel, then rerun.`);

await writeFile("data/shorts.json", JSON.stringify({
  exported_at: new Date().toISOString(),
  source: { channel_id: CHANNEL_ID, method: "youtube-data-api", ordering: "newest first" },
  count: videos.length,
  shorts: videos
}, null, 2) + "\n");

const metaOut = Object.fromEntries(Object.entries(meta).map(([id, m]) => [id, {
  published_at: m.published_at,
  vertical: m.vertical,
  thumbnail: m.thumbnail,
  duration_seconds: m.duration_seconds,
  views: m.views,
  description: m.description
}]));
await writeFile("data/video-meta.json", JSON.stringify(metaOut, null, 1) + "\n");

// 4. Sort the videos we already prepared for.
const save = (path, data, indent) => writeFile(path, JSON.stringify(data, null, indent) + "\n");
const upcoming = JSON.parse(await readFile("data/upcoming.json", "utf8"));
const slugs = JSON.parse(await readFile("data/video-slugs.json", "utf8"));
const topics = JSON.parse(await readFile("data/health-topics.json", "utf8"));
// Emoji, hashtags and punctuation often change between planning and posting; letters don't.
const key = title => cleanTitle(title).normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");
const planned = new Map(Object.keys(upcoming).map(title => [key(title), title]));
const taken = new Set(Object.values(slugs).map(s => s.slug));
let sorted = 0;
for (const v of videos) {
  const title = planned.get(key(v.title));
  if (!title || !upcoming[title] || slugs[v.youtube_id]) continue;
  const { topic: name, ...entry } = upcoming[title];
  const topic = topics.find(t => t.slug === name);
  if (!topic || taken.has(entry.slug)) { console.warn(`::warning::upcoming.json: bad topic or used slug for ${title}`); continue; }
  slugs[v.youtube_id] = entry;
  taken.add(entry.slug);
  if (!topics.some(t => t.ids.includes(v.youtube_id))) topic.ids.push(v.youtube_id);
  delete upcoming[title];
  sorted++;
}
if (sorted) {
  await save("data/video-slugs.json", slugs, 1);
  await save("data/health-topics.json", topics, 2);
  await save("data/upcoming.json", upcoming, 1);
}
const unsorted = videos.filter(v => !slugs[v.youtube_id]);
if (unsorted.length) console.warn(`::warning::${unsorted.length} videos still need a topic, slug and Roman Urdu: ${unsorted.map(v => v.youtube_id).join(" ")}`);
console.log(`Sorted ${sorted} new videos from upcoming.json; ${Object.keys(upcoming).length} still to come.`);

console.log(`Catalog: ${videos.length} videos, ${added.length} new, ${removed.length} no longer public.`);
for (const v of added) console.log(`  + ${v.youtube_id} ${v.track} ${v.title}`);
