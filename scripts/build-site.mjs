// Builds the static site into dist/ from data/*.json. No dependencies, no database:
// the catalog lives in git and scripts/refresh-catalog.mjs keeps it current.
//
//   /                     home
//   /topics/<slug>/       everyday-health topics + student track topics
//   /learn/<slug>/        ordered starter paths (MPH, MHA/MBA)
//   /videos/              searchable library of every video
//   /videos/<slug>/       one watch page per video (VideoObject structured data);
//                         /videos/<id>/ until the video has a slug, then a 301
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { cleanTitle } from "./titles.mjs";

const OUT = "dist";
const BASE = "https://www.masteringessentials.com";
const CHANNEL_ID = "UC8Ux9uG3hYIjKdym7mD-8GA";
const CHANNEL_URL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const SUBSCRIBE_URL = `${CHANNEL_URL}?sub_confirmation=1`;
const SITE = "Mastering Essentials";
const SOCIAL = [
  { name: "YouTube", url: "https://www.youtube.com/@MasteringEssentials" },
  { name: "TikTok", url: "https://www.tiktok.com/@masteringessentials" },
  { name: "Instagram", url: "https://www.instagram.com/masteringessentials/" },
  { name: "Facebook", url: "https://www.facebook.com/people/Mastering-Essentials/61589283063649/" },
  { name: "Threads", url: "https://www.threads.com/@masteringessentials" }
];
const socialLinks = cls => `<ul class="${cls}">${SOCIAL.map(s => `<li><a href="${s.url}" target="_blank" rel="noopener me" data-event="social_click" lang="en" dir="ltr">${s.name}</a></li>`).join("")}</ul>`;

const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const config = await readJson("site.config.json");
const { shorts } = await readJson("data/shorts.json");
const meta = await readJson("data/video-meta.json");
const healthTopics = await readJson("data/health-topics.json");
const learning = await readJson("data/learning.json");

// Readable URLs: data/video-slugs.json maps a YouTube id to { slug, roman?, romanSummary? }.
// roman/romanSummary are Roman Urdu, shown under the title so "bachon ka bukhar" searches match.
// A slug is permanent once published: the old /videos/<id>/ URL 301s to it.
const slugInfo = await readJson("data/video-slugs.json");
const slugOf = new Map();
// Videos the hand-kept files know but YouTube no longer lists (deleted, private or unlisted).
// They are left out of the site and their old address goes to their topic, so one removed
// video cannot stop the daily refresh. They come back by themselves if made public again.
const review = (await readJson("data/category-review.json")).videos;
const gone = new Set();
const isGone = id => {
  if (shorts.some(v => v.youtube_id === id)) return false;
  if (!slugInfo[id] && !review[id]) return false; // never seen: a typo, and the callers throw
  gone.add(id);
  return true;
};
{
  const ids = new Set(shorts.map(v => v.youtube_id));
  const seen = new Set();
  for (const [id, s] of Object.entries(slugInfo)) {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.slug || "") || s.slug.length > 80) throw new Error(`video-slugs.json: bad slug "${s.slug}" for ${id}`);
    // 11 characters could be read as a YouTube id, so /videos/<11 chars>/ stays reserved for ids.
    if (seen.has(s.slug) || s.slug.length === 11) throw new Error(`video-slugs.json: slug "${s.slug}" is taken or looks like a video id`);
    if (!s.roman !== !s.romanSummary) throw new Error(`video-slugs.json: ${id} needs both roman and romanSummary, or neither`);
    seen.add(s.slug);
    if (isGone(id)) continue;
    slugOf.set(id, s.slug);
  }
  // duplicateOf: the same video uploaded twice. The copy keeps its page but canonicals to
  // the original, stays out of the sitemap and is not listed anywhere on the site.
  for (const [id, s] of Object.entries(slugInfo)) {
    if (!s.duplicateOf || gone.has(id)) continue;
    // The original is gone: the copy becomes a normal page.
    if (isGone(s.duplicateOf)) { delete s.duplicateOf; continue; }
    if (s.duplicateOf === id || !ids.has(s.duplicateOf)) throw new Error(`video-slugs.json: ${id} duplicateOf unknown video ${s.duplicateOf}`);
    if (slugInfo[s.duplicateOf]?.duplicateOf) throw new Error(`video-slugs.json: ${id} duplicateOf ${s.duplicateOf}, which is itself a duplicate`);
  }
}

// Share cards: assets/og/<id>.jpg, made locally by scripts/make-share-cards.mjs (1200x630).
// The ?v= hash makes WhatsApp and Facebook fetch a redrawn card instead of their cached copy.
const shareCards = new Map();
for (const file of (await readdir("assets/og").catch(() => [])).filter(f => f.endsWith(".jpg"))) {
  const hash = createHash("sha1").update(await readFile(`assets/og/${file}`)).digest("hex").slice(0, 8);
  shareCards.set(file.slice(0, -4), `/assets/og/${file}?v=${hash}`);
}

// Written guides: data/guides/<youtube_id>.md, shown under the video on its watch page.
// Format: a front matter block (summary, reviewed, sources as "Name | URL" lines),
// then Markdown limited to ## / ### headings, paragraphs, "- " and "1. " lists, **bold**.
function parseGuide(id, text, where = "guides") {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${where}/${id}.md: missing front matter`);
  const head = { sources: [] };
  let inSources = false;
  for (const line of m[1].split("\n")) {
    if (/^sources:\s*$/.test(line)) { inSources = true; continue; }
    if (inSources && /^\s*-\s+/.test(line)) {
      const [name, url] = line.replace(/^\s*-\s+/, "").split(/\s+\|\s+/);
      if (!/^https:\/\//.test(url || "")) throw new Error(`${where}/${id}.md: bad source line "${line}"`);
      head.sources.push({ name: name.trim(), url: url.trim() });
      continue;
    }
    inSources = false;
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) head[kv[1]] = kv[2].trim();
  }
  for (const key of ["summary", "reviewed"]) if (!head[key]) throw new Error(`${where}/${id}.md: missing ${key}`);
  if (head.sources.length < 2) throw new Error(`${where}/${id}.md: needs at least 2 sources`);
  const words = m[2].replace(/\[\[video:[\w-]+\]\]/g, "").split(/\s+/).filter(Boolean).length;
  return { ...head, words, markdown: m[2], html: where === "guides" ? renderMarkdown(m[2]) : "" };
}

// embed(id) renders a "[[video:ID]]" line; headings get ids when an article needs a contents list.
function renderMarkdown(md, { embed = null, headingIds = false } = {}) {
  const inline = t => esc(t).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  const out = [];
  let h2 = 0;
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) { close(); continue; }
    let m;
    if ((m = line.match(/^\[\[video:([\w-]{11})\]\]$/))) {
      if (!embed) throw new Error(`video embed not allowed here: ${line}`);
      close(); out.push(embed(m[1])); continue;
    }
    if ((m = line.match(/^(#{2,3})\s+(.*)$/))) {
      close();
      const id = headingIds && m[1].length === 2 ? ` id="s${++h2}"` : "";
      out.push(`<h${m[1].length}${id}>${inline(m[2])}</h${m[1].length}>`);
      continue;
    }
    if ((m = line.match(/^[-•]\s+(.*)$/)) || (m = line.match(/^\d+[.)]\s+(.*)$/))) {
      const kind = /^\d/.test(line) ? "ol" : "ul";
      if (list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[1])}</li>`);
      continue;
    }
    close();
    out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join("\n");
}

// Topic articles: data/articles/<slug>.md, long guides at /guides/<slug>/ with shorts
// embedded inline via "[[video:ID]]" lines. Extra front matter: title, topic.
const articles = new Map();
for (const file of (await readdir("data/articles").catch(() => [])).filter(f => f.endsWith(".md"))) {
  const slug = file.slice(0, -3);
  const a = parseGuide(slug, await readFile(`data/articles/${file}`, "utf8"), "articles");
  if (!a.title || !a.topic) throw new Error(`articles/${file}: needs title and topic`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.published || "")) throw new Error(`articles/${file}: published must be YYYY-MM-DD`);
  a.slug = slug;
  a.videoIds = [...a.markdown.matchAll(/^\[\[video:([\w-]{11})\]\]$/gm)].map(x => x[1]);
  if (!a.videoIds.length) throw new Error(`articles/${file}: embeds no videos`);
  articles.set(slug, a);
}

const guides = new Map();
for (const file of (await readdir("data/guides").catch(() => [])).filter(f => f.endsWith(".md"))) {
  const id = file.slice(0, -3);
  guides.set(id, parseGuide(id, await readFile(`data/guides/${file}`, "utf8")));
}

// ---------- helpers ----------

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
const urduDigits = value => String(value).replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d]);
const MONTHS = ["جنوری", "فروری", "مارچ", "اپریل", "مئی", "جون", "جولائی", "اگست", "ستمبر", "اکتوبر", "نومبر", "دسمبر"];
const urduDate = iso => {
  const d = new Date(iso);
  return `${urduDigits(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${urduDigits(d.getUTCFullYear())}`;
};
const clock = secs => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
const isoDuration = secs => `PT${Math.floor(secs / 60) ? `${Math.floor(secs / 60)}M` : ""}${secs % 60}S`;
const THUMB_FILE = { maxres: "maxresdefault", standard: "sddefault", high: "hqdefault" };
const thumb = (id, size = "hqdefault") => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${size}.jpg`;
const watchPath = id => `/videos/${slugOf.get(id) || id}/`;
const truncate = (text, max) => text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
const jsonLd = data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

// Description → paragraphs and bullet lists, minus hashtags and follow prompts.
function descriptionBlocks(text) {
  return String(text).split(/\n\s*\n/).map(block => block.trim()).filter(block =>
    block && !/^(#\S+\s*)+$/.test(block) && !/فالو کریں|subscribe/i.test(block)
  ).map(block => {
    const lines = block.split("\n").map(line => line.trim()).filter(Boolean);
    if (lines.every(line => /^[•\-–]/.test(line))) {
      return { list: lines.map(line => line.replace(/^[•\-–]\s*/, "")) };
    }
    return { text: lines.join(" ").replace(/\s*#\S+/g, "").trim() };
  }).filter(block => block.list || block.text);
}
const plainSummary = blocks => blocks.map(b => b.text || b.list.join("، ")).join(" ");

// ---------- the catalog ----------

const studentTopics = learning.filter(c => c.kind === "topics" && c.slug !== "everyday-health");
const learnPaths = learning.filter(c => c.kind === "learn");
const goneTopic = new Map();
for (const c of [...healthTopics, ...learning]) {
  for (const id of c.ids) if (isGone(id) && !goneTopic.has(id) && c.kind !== "learn" && c.slug !== "everyday-health") goneTopic.set(id, c.slug);
  c.ids = c.ids.filter(id => !gone.has(id));
}
const topicOf = new Map();
for (const topic of healthTopics) for (const id of topic.ids) topicOf.set(id, topic);
for (const topic of studentTopics) for (const id of topic.ids) if (!topicOf.has(id)) topicOf.set(id, topic);

const videos = shorts.map(v => {
  const m = meta[v.youtube_id];
  if (!m) throw new Error(`No metadata for ${v.youtube_id}; run scripts/refresh-catalog.mjs`);
  const blocks = descriptionBlocks(m.description);
  // A hand-written title in data/video-slugs.json wins over the cleaned YouTube title.
  const title = slugInfo[v.youtube_id]?.title || cleanTitle(v.title);
  return {
    id: v.youtube_id,
    title,
    duplicateOf: slugInfo[v.youtube_id]?.duplicateOf || "",
    roman: slugInfo[v.youtube_id]?.roman || "",
    romanSummary: slugInfo[v.youtube_id]?.romanSummary || "",
    shareCard: shareCards.get(v.youtube_id) || "",
    youtubeUrl: v.url,
    track: v.track,
    format: v.format,
    vertical: m.vertical !== false,
    poster: thumb(v.youtube_id, THUMB_FILE[m.thumbnail] || "hqdefault"),
    published: m.published_at,
    seconds: m.duration_seconds,
    views: m.views,
    blocks,
    summary: truncate(plainSummary(blocks) || title, 155),
    topic: topicOf.get(v.youtube_id) || null,
    guide: guides.get(v.youtube_id) || null
  };
}).sort((a, b) => b.published.localeCompare(a.published));
const byId = new Map(videos.map(v => [v.id, v]));
// Lists show each video once: re-uploaded copies (duplicateOf) are left out.
const listed = videos.filter(v => !v.duplicateOf);
const health = listed.filter(v => v.track === "HEALTH");
const popular = [...health].sort((a, b) => b.views - a.views);

for (const id of guides.keys()) if (!byId.has(id) && !isGone(id)) throw new Error(`data/guides/${id}.md has no matching video`);
// Future-dated articles are checked like the rest, then left out until their day in Pakistan.
// The daily job rebuilds the site, so each one appears on its "published" date.
// PREVIEW_FUTURE=1 builds them all for a local look; never set it for a deploy.
const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" });
const isDue = a => a.published <= today || process.env.PREVIEW_FUTURE === "1";
const articleOf = new Map();
for (const a of [...articles.values()].sort((x, y) => x.published.localeCompare(y.published))) {
  if (!healthTopics.some(t => t.slug === a.topic)) throw new Error(`articles/${a.slug}.md: unknown topic ${a.topic}`);
  a.videoIds = a.videoIds.filter(id => !isGone(id));
  if (!a.videoIds.length) throw new Error(`articles/${a.slug}.md: none of its videos are public`);
  for (const id of a.videoIds) {
    if (!byId.has(id)) throw new Error(`articles/${a.slug}.md embeds unknown video ${id}`);
    if (isDue(a) && !articleOf.has(id)) articleOf.set(id, a);
  }
}
const queued = [...articles.values()].filter(a => !isDue(a)).map(a => a.published).sort();
for (const a of articles.values()) if (!isDue(a)) articles.delete(a.slug);
const newestArticles = [...articles.values()].sort((a, b) => b.published.localeCompare(a.published));
for (const c of [...healthTopics, ...learning]) {
  for (const id of c.ids) if (!byId.has(id)) throw new Error(`${c.slug} lists unknown video ${id}`);
  c.ids = c.ids.filter(id => !byId.get(id).duplicateOf);
}

// Guide for a video that is about the same subject but not embedded in it: the "match" line
// in the guide's front matter is a pattern tested against the video title.
const guideFor = v => articleOf.get(v.id) || (v.track === "HEALTH" && [...articles.values()].find(a => a.match && new RegExp(a.match).test(v.title))) || null;

const assetVersion = createHash("sha1")
  .update(await readFile("assets/site.css")).update(await readFile("assets/site.js"))
  .digest("hex").slice(0, 10);

// ---------- icons (lucide, MIT) ----------

const ICONS = {
  children: '<path d="M9 12h.01"/><path d="M15 12h.01"/><path d="M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5"/><path d="M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"/>',
  medicines: '<path d="m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"/><path d="m8.5 8.5 7 7"/>',
  food: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  "home-safety": '<path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6"/><path d="M9 13h6"/>',
  conditions: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
  "body-habits": '<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>',
  "air-water-heat": '<path d="M12.8 19.6A2 2 0 1 0 14 16H2"/><path d="M17.5 8a2.5 2.5 0 1 1 2 4H2"/><path d="M9.8 4.4A2 2 0 1 1 11 8H2"/>',
  "health-sense": '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  student: '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98"/><path d="m15.41 6.51-6.82 3.98"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  arrow: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  play: '<path d="M6 3.5v17a1 1 0 0 0 1.5.86l14-8.5a1 1 0 0 0 0-1.72l-14-8.5A1 1 0 0 0 6 3.5Z" fill="currentColor" stroke="none"/>',
};
const icon = (name, cls = "icon") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.student}</svg>`;

// ---------- layout ----------

const ORG = {
  "@type": "Organization",
  "@id": `${BASE}/#organization`,
  name: SITE,
  url: `${BASE}/`,
  logo: `${BASE}/assets/mastering-essentials-logo-mark.svg`,
  founder: {
    "@type": "Person",
    "@id": "https://fauwadahmed.com/#person",
    name: "Fauwad Ahmed",
    url: "https://fauwadahmed.com/"
  },
  parentOrganization: {
    "@type": "Organization",
    "@id": "https://nusratwaliventures.com/#organization",
    name: "Nusrat Wali Ventures LLC",
    url: "https://nusratwaliventures.com/"
  },
  sameAs: [CHANNEL_URL, ...SOCIAL.map(s => s.url)]
};

const HOME_FAQ = [
  {
    question: "Mastering Essentials کس کے لیے ہے؟",
    answer: "یہ اردو بولنے والے خاندانوں، طلبہ اور ہیلتھ کیئر سے وابستہ افراد کے لیے ہے۔ یہاں روزمرہ صحت کے مختصر مواد کے ساتھ پبلک ہیلتھ اور ہیلتھ کیئر مینجمنٹ کے تعارفی اسباق بھی موجود ہیں۔"
  },
  {
    question: "کیا یہ طبی مشورہ یا تشخیص فراہم کرتا ہے؟",
    answer: "نہیں۔ یہ مواد عام تعلیمی معلومات کے لیے ہے اور ڈاکٹر کی تشخیص یا علاج کا متبادل نہیں۔ ہنگامی صورت میں فوراً مقامی ایمرجنسی سروس یا قریبی ہسپتال سے رابطہ کریں۔"
  },
  {
    question: "صحت کی معلومات کن ذرائع پر مبنی ہیں؟",
    answer: "مواد تیار کرتے وقت عالمی ادارۂ صحت اور سرکاری صحت اداروں جیسے معتبر ذرائع دیکھے جاتے ہیں۔ جہاں دستیاب ہوں، تحریری رہنما میں اصل حوالوں کے روابط بھی دیے جاتے ہیں۔"
  },
  {
    question: "کیا تمام مواد اردو میں ہے؟",
    answer: "روزمرہ صحت کا بنیادی مواد صاف اور عام فہم اردو میں ہے۔ پبلک ہیلتھ اور ہیلتھ کیئر مینجمنٹ کے بعض پرانے اسباق میں انگریزی اصطلاحات بھی استعمال ہو سکتی ہیں۔"
  },
  {
    question: "میں کسی خاص موضوع کی ویڈیو کیسے تلاش کروں؟",
    answer: "ہوم پیج یا تمام ویڈیوز کے صفحے پر تلاش استعمال کریں، یا بچوں کی صحت، دوا، غذائیت، گھر کی حفاظت اور عام بیماریوں جیسے موضوعات میں سے انتخاب کریں۔"
  }
];

function analytics() {
  const id = config.gaMeasurementId;
  if (!id) return "";
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${esc(id)}"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag("js",new Date());gtag("config",${JSON.stringify(id)});</script>`;
}

// image: a full URL, or a site path to one of our own 1200x630 JPEGs (share cards, og-default).
function page({ path, canonicalPath = path, title, description, image, imageAlt, schema = [], body, ogType = "website" }) {
  const url = `${BASE}${canonicalPath}`;
  // Add the brand only when it fits in ~65 characters and is not already there; never cut the title.
  const branded = `${title} | ${SITE}`;
  const fullTitle = path === "/" || title.includes(SITE) || branded.length > 65 ? title : branded;
  const own = !image || image.startsWith("/");
  const img = own ? `${BASE}${image || "/assets/og-default.jpg"}` : image;
  const imgSize = own ? `\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:type" content="image/jpeg">` : "";
  return `<!doctype html>
<html lang="ur" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script defer src="https://msdrills.com/site-monitoring/vitals.js" data-site-id="masteringessentials"></script>
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="index, follow, max-image-preview:large, max-video-preview:-1">
<meta name="theme-color" content="#00696d">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ur" href="${url}">
<link rel="alternate" hreflang="x-default" href="${url}">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="${SITE}">
<meta property="og:locale" content="ur_PK">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${esc(img)}">${imgSize}
<meta property="og:image:alt" content="${esc(imageAlt || title)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(fullTitle)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(img)}">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="preconnect" href="https://i.ytimg.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Nastaliq+Urdu:wght@400;700&family=Inter:wght@500;700&display=swap">
<link rel="stylesheet" href="/assets/site.css?v=${assetVersion}">
${analytics()}
${schema.length ? jsonLd({ "@context": "https://schema.org", "@graph": schema }) : ""}
</head>
<body>
<a class="skip-link" href="#main">مرکزی مواد پر جائیں</a>
${header(path)}
<main id="main">
${body}
</main>
${footer()}
<script src="/assets/site.js?v=${assetVersion}" defer></script>
</body>
</html>
`;
}

function header(path) {
  const link = (href, label) =>
    `<a href="${href}"${path === href || (href !== "/" && path.startsWith(href)) ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<header class="site-header">
<div class="wrap header-inner">
<a class="brand" href="/" aria-label="${SITE}، ہوم">
<img src="/assets/mastering-essentials-logo-mark.svg" alt="" width="40" height="40">
<span class="brand-name" lang="en" dir="ltr">Mastering<br>Essentials</span>
</a>
<button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-nav"><span></span><span></span><span></span><span class="sr-only">مینو</span></button>
<nav class="site-nav" id="site-nav" aria-label="مرکزی">
${link("/#topics", "موضوعات")}
${articles.size ? link("/guides/", "مکمل رہنما") : ""}
${link("/videos/", "تمام ویڈیوز")}
${link("/#students", "طلبہ کے لیے")}
${link("/#about", "ہمارے بارے میں")}
</nav>
<form class="header-search" action="/videos/" role="search">
<label class="sr-only" for="header-q">ویڈیو تلاش کریں</label>
<input id="header-q" name="q" type="search" placeholder="تلاش کریں…" autocomplete="off">
<button type="submit" aria-label="تلاش">${icon("search")}</button>
</form>
<a class="subscribe" href="${SUBSCRIBE_URL}" target="_blank" rel="noopener" data-event="subscribe_click"><span>سبسکرائب</span></a>
</div>
</header>`;
}

function footer() {
  const year = urduDigits(new Date().getUTCFullYear());
  return `<div class="frieze" aria-hidden="true"></div>
<footer class="site-footer">
<div class="wrap footer-inner">
<div class="footer-brand">
<strong lang="en" dir="ltr">Mastering Essentials</strong>
<p>روزمرہ صحت کی آسان اور قابلِ اعتماد باتیں، اردو میں۔</p>
<h2 class="follow-title">ہمیں فالو کریں</h2>
${socialLinks("social")}
</div>
<nav aria-label="موضوعات">
<h2>موضوعات</h2>
<ul>${healthTopics.map(t => `<li><a href="/topics/${t.slug}/">${esc(t.title)}</a></li>`).join("")}</ul>
</nav>
<nav aria-label="مزید">
<h2>مزید</h2>
<ul>
<li><a href="/videos/">تمام ویڈیوز</a></li>
${newestArticles.slice(0, 5).map(a => `<li><a href="/guides/${a.slug}/">${esc(a.title.split(":")[0])}</a></li>`).join("\n")}
<li><a href="/learn/mph/">پبلک ہیلتھ: آغاز</a></li>
<li><a href="/learn/mhamba/">ہیلتھ کیئر مینجمنٹ: آغاز</a></li>
<li><a href="${CHANNEL_URL}" target="_blank" rel="noopener">یوٹیوب چینل</a></li>
<li><a href="/privacy/">پرائیویسی پالیسی</a></li>
<li><a href="/terms/">شرائطِ استعمال</a></li>
</ul>
</nav>
</div>
<div class="wrap footer-note">
<p>${icon("shield")} یہ ویڈیوز عام معلومات کے لیے ہیں، ڈاکٹر کے مشورے کا متبادل نہیں۔ ہنگامی صورت میں فوراً قریبی ہسپتال جائیں۔</p>
<p>ویڈیوز کی تصاویر <span lang="en" dir="ltr">AI</span> (مصنوعی ذہانت) سے بنائی جاتی ہیں، اصل لوگوں یا مریضوں کی نہیں ہیں۔</p>
<p>© ${year} <span lang="en" dir="ltr">Mastering Essentials</span> · <a href="https://nusratwaliventures.com"><span lang="en" dir="ltr">Nusrat Wali Ventures</span> کا حصہ</a></p>
</div>
</footer>`;
}

// ---------- components ----------

function videoCard(v, { eager = false, showTopic = false } = {}) {
  return `<li class="vcard${v.vertical ? "" : " vcard-wide"}" data-title="${esc(v.title)}"${v.roman ? ` data-roman="${esc(v.roman)}"` : ""} data-topic="${esc(v.topic?.slug || "")}" data-track="${esc(v.track)}">
<a href="${watchPath(v.id)}">
<span class="vthumb"><img src="${thumb(v.id)}" alt="" width="480" height="360" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async"></span>
<span class="vmeta"><span class="vdur" dir="ltr">${clock(v.seconds)}</span>${v.guide ? `<span class="vguide">تحریری رہنما</span>` : ""}</span>
<span class="vtitle" dir="auto">${esc(v.title)}</span>
${showTopic && v.topic ? `<span class="vtopic">${esc(v.topic.title)}</span>` : ""}
</a>
</li>`;
}
const videoGrid = (list, opts) => `<ul class="vgrid${opts?.rail ? " vgrid-rail" : ""}">${list.map(v => videoCard(v, opts)).join("\n")}</ul>\n<p class="yt-src">ویڈیوز بشکریہ <a href="https://www.youtube.com" target="_blank" rel="noopener">YouTube</a></p>`;
const videoRail = (list, label) => `<ul class="vrail" aria-label="${esc(label)}">${list.map(v => videoCard(v)).join("\n")}</ul>`;

function sectionHead(title, id, more) {
  return `<div class="section-head">
<div><h2 id="${id}">${title}</h2></div>
${more ? `<a class="more" href="${more.href}">${more.label} ${icon("arrow")}</a>` : ""}
</div>`;
}

function breadcrumbs(items) {
  return `<nav class="crumbs" aria-label="آپ یہاں ہیں"><ol>${items.map((item, i) =>
    i === items.length - 1
      ? `<li aria-current="page">${esc(item.name)}</li>`
      : `<li><a href="${item.path}">${esc(item.name)}</a></li>`).join("")}</ol></nav>`;
}
// WhatsApp first: it is where Urdu-speaking families pass health tips on. The second
// button uses the phone's share sheet, or copies the link where there is none (site.js).
function shareBar(path, title) {
  const url = `${BASE}${path}`;
  const text = `${title}\n${url}`;
  return `<div class="share" data-share-url="${esc(url)}" data-share-title="${esc(title)}">
<a class="btn btn-whatsapp" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener" data-share="whatsapp">${icon("chat")}<span>واٹس ایپ پر شیئر کریں</span></a>
<button class="btn btn-ghost" type="button" data-share="native">${icon("share")}<span>شیئر کریں</span></button>
<span class="share-status" role="status" aria-live="polite"></span>
</div>`;
}

const breadcrumbSchema = items => ({
  "@type": "BreadcrumbList",
  itemListElement: items.map((item, i) => ({ "@type": "ListItem", position: i + 1, name: item.name, item: `${BASE}${item.path}` }))
});

// ---------- pages ----------

const pages = new Map();

function homePage() {
  const hero = popular.slice(0, 3);
  const latest = health.slice(0, 10);
  const topicCards = healthTopics.map(t => {
    return `<li><a class="topic-card" href="/topics/${t.slug}/">
<span class="topic-icon">${icon(t.slug)}</span>
<span class="topic-text"><strong>${esc(t.title)}</strong><span>${esc(t.description)}</span></span>
<span class="topic-count">${urduDigits(t.ids.length)} ویڈیوز</span>
</a></li>`;
  }).join("\n");
  const chips = [
    ...healthTopics.slice(0, 4).map(t => `<a class="chip" href="/topics/${t.slug}/">${esc(t.title)}</a>`),
    `<a class="chip" href="#students">طلبہ: MPH اور MHA/MBA</a>`
  ].join("");

  const body = `
<section class="hero">
<div class="wrap hero-inner">
<div class="hero-copy">
<h1>صحت کی آسان باتیں، اپنی زبان میں</h1>
<p class="lede">بچوں کی دیکھ بھال، دوا کا درست استعمال، کھانا، گھر کی حفاظت اور عام بیماریاں۔ ہر سوال کا مختصر اور معتبر جواب، صاف اردو میں۔</p>
<form class="hero-search" action="/videos/" role="search">
<label class="sr-only" for="hero-q">کس بارے میں جاننا چاہتے ہیں؟</label>
${icon("search")}
<input id="hero-q" name="q" type="search" placeholder="مثلاً: بخار، شوگر، ڈینگی…" autocomplete="off">
<button type="submit">تلاش کریں</button>
</form>
<div class="chips" aria-label="مقبول موضوعات">${chips}</div>
</div>
<div class="hero-stack" aria-hidden="true">
${hero.map((v, i) => `<a class="stack-card stack-${i + 1}" href="${watchPath(v.id)}" tabindex="-1"><img src="${thumb(v.id)}" alt="" width="480" height="360" loading="lazy"></a>`).join("")}
</div>
</div>
</section>
<div class="frieze" aria-hidden="true"></div>

<section class="section" aria-labelledby="topics">
<div class="wrap">
${sectionHead("آپ کس بارے میں جاننا چاہتے ہیں؟", "topics")}
<ul class="topic-grid">${topicCards}</ul>
</div>
</section>

${articles.size ? `<section class="section" aria-labelledby="guides">
<div class="wrap">
${sectionHead("مکمل رہنما", "guides", { href: "/guides/", label: "تمام رہنما" })}
${articleCards(newestArticles.slice(0, 6))}
</div>
</section>` : ""}

<section class="section section-tint" aria-labelledby="popular">
<div class="wrap">
${sectionHead("سب سے زیادہ دیکھی گئی ویڈیوز", "popular", { href: "/videos/?sort=popular", label: "سب دیکھیں" })}
${videoRail(popular.slice(0, 12), "سب سے زیادہ دیکھی گئی ویڈیوز")}
</div>
</section>

<section class="section" aria-labelledby="latest">
<div class="wrap">
${sectionHead("تازہ ترین", "latest", { href: "/videos/", label: `تمام ${urduDigits(listed.length)} ویڈیوز` })}
${videoGrid(latest, { rail: true })}
</div>
</section>

<section class="section" aria-labelledby="about">
<div class="wrap">
${sectionHead("ہم یہ ویڈیوز کیسے بناتے ہیں", "about")}
<div class="about-grid">
<ul class="promise">
<li>${icon("shield", "icon icon-lg")}<h3>معتبر ذرائع</h3><p>مواد تیار کرتے وقت عالمی ادارۂ صحت اور سرکاری صحت اداروں جیسے معتبر ذرائع دیکھے جاتے ہیں۔ جہاں دستیاب ہوں، حوالے تحریری رہنما یا ویڈیو کی تفصیل میں شامل کیے جاتے ہیں۔</p></li>
<li>${icon("chat", "icon icon-lg")}<h3>صاف اردو</h3><p>مشکل طبی الفاظ کے بجائے وہ زبان جو گھر میں بولی جاتی ہے، تاکہ ہر عمر کے لوگ سمجھ سکیں۔</p></li>
<li>${icon("clock", "icon icon-lg")}<h3>ایک منٹ سے کم</h3><p>ایک ویڈیو، ایک بات۔ جو آج ہی گھر میں آزمائی جا سکے۔</p></li>
<li>${icon("image", "icon icon-lg")}<h3>تصاویر <span lang="en" dir="ltr">AI</span> سے بنتی ہیں</h3><p>ویڈیوز میں نظر آنے والے لوگ اور مناظر مصنوعی ذہانت سے بنائے جاتے ہیں۔ یہ اصل مریضوں یا ڈاکٹروں کی تصاویر نہیں ہیں۔</p></li>
</ul>
<div class="editorial-note"><h3>ڈاکٹر فواد احمد</h3><p><strong>بانی اور ادارتی نگرانی</strong></p><p>طبی، عوامی صحت اور ہیلتھ کیئر آپریشنز کے پس منظر کے ساتھ، صحت کی بات کو صاف اور قابلِ عمل اردو میں پیش کرنے کی کوشش۔</p><a class="more" href="https://fauwadahmed.com/" target="_blank" rel="noopener">تعارف پڑھیں ${icon("arrow")}</a></div>
</div>
<p class="disclaimer">${icon("shield")} یہ ویڈیوز عام معلومات کے لیے ہیں۔ علاج یا دوا میں تبدیلی کے لیے ہمیشہ اپنے ڈاکٹر سے مشورہ کریں۔</p>
</div>
</section>

<section class="section section-tint" aria-labelledby="faq-title">
<div class="wrap faq-wrap">
${sectionHead('<span lang="en" dir="ltr">Mastering Essentials</span> کے بارے میں', "faq-title")}
<div class="faq-list">
${HOME_FAQ.map(item => `<details><summary>${esc(item.question).replace("Mastering Essentials", '<span lang="en" dir="ltr">Mastering Essentials</span>')}</summary><p>${esc(item.answer)}</p></details>`).join("\n")}
</div>
</div>
</section>

<section class="section" aria-labelledby="students">
<div class="wrap">
${sectionHead("پبلک ہیلتھ اور ہیلتھ کیئر مینجمنٹ، اردو میں", "students")}
<div class="paths">
${learnPaths.map(p => `<a class="path-card" href="/learn/${p.slug}/">${icon("student", "icon icon-lg")}<strong>${esc(p.title)}</strong><span>${esc(p.description)}</span><span class="more">آغاز کریں ${icon("arrow")}</span></a>`).join("\n")}
</div>
<div class="chips chips-center">${studentTopics.map(t => `<a class="chip" href="/topics/${t.slug}/">${esc(t.title)} <small>${urduDigits(t.ids.length)}</small></a>`).join("")}</div>
</div>
</section>

<section class="cta">
<div class="wrap cta-inner">
<div><h2>ہر روز نئی ویڈیوز</h2><p>جہاں آپ ویڈیوز دیکھتے ہیں، وہیں ہمیں فالو کریں۔</p></div>
${socialLinks("social social-cta")}
</div>
</section>`;

  return page({
    path: "/",
    title: `${SITE} | صحت کی آسان باتیں، اردو میں`,
    description: "روزمرہ صحت پر مختصر اردو ویڈیوز: بچوں کی صحت، دوا کا درست استعمال، کھانا اور غذائیت، گھر کی حفاظت اور عام بیماریاں۔ معتبر ذرائع، آسان زبان۔",
    schema: [
      ORG,
      {
        "@type": "WebSite",
        "@id": `${BASE}/#website`,
        url: `${BASE}/`,
        name: SITE,
        inLanguage: "ur",
        publisher: { "@id": `${BASE}/#organization` },
        potentialAction: {
          "@type": "SearchAction",
          target: { "@type": "EntryPoint", urlTemplate: `${BASE}/videos/?q={search_term_string}` },
          "query-input": "required name=search_term_string"
        }
      },
      {
        "@type": "FAQPage",
        "@id": `${BASE}/#faq`,
        mainEntity: HOME_FAQ.map(item => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: { "@type": "Answer", text: item.answer }
        }))
      }
    ],
    body
  });
}

function collectionPage({ path, title, seoTitle = title, roman = "", description, list, crumbs, ordered = false, featured = [] }) {
  const body = `
<section class="page-head">
<div class="wrap">
${breadcrumbs(crumbs)}
<h1>${esc(title)}</h1>
${roman ? `<p class="roman roman-title" lang="ur-Latn" dir="ltr">${esc(roman)}</p>` : ""}
<p class="lede">${esc(description)}</p>
<p class="page-count">${urduDigits(list.length)} ویڈیوز</p>
</div>
</section>
<section class="section section-tight">
<div class="wrap">
${featured.length ? articleCards(featured) : ""}
${ordered
    ? `<ol class="path-list">${list.map((v, i) => `<li><a href="${watchPath(v.id)}"><span class="step">${urduDigits(i + 1)}</span><img src="${thumb(v.id)}" alt="" width="480" height="360"><span dir="auto">${esc(v.title)}</span></a></li>`).join("")}</ol>`
    : videoGrid(list, { eager: true })}
</div>
</section>`;
  return page({
    path, title: seoTitle, description,
    image: list[0]?.poster,
    schema: [
      ORG,
      {
        "@type": "CollectionPage",
        "@id": `${BASE}${path}#page`,
        url: `${BASE}${path}`,
        name: title,
        description,
        inLanguage: "ur",
        isPartOf: { "@id": `${BASE}/#website` },
        mainEntity: {
          "@type": "ItemList",
          itemListElement: list.map((v, i) => ({ "@type": "ListItem", position: i + 1, url: `${BASE}${watchPath(v.id)}` }))
        }
      },
      breadcrumbSchema(crumbs)
    ],
    body
  });
}

function watchPage(v) {
  const topic = v.topic;
  const guide = guideFor(v);
  const crumbs = [{ name: "ہوم", path: "/" }];
  if (topic) crumbs.push({ name: topic.title, path: `/topics/${topic.slug}/` });
  else crumbs.push({ name: "تمام ویڈیوز", path: "/videos/" });
  crumbs.push({ name: v.title, path: watchPath(v.id) });

  const pool = topic ? topic.ids.map(id => byId.get(id)) : listed.filter(o => o.track === v.track);
  const related = pool.filter(o => o.id !== v.id).sort((a, b) => b.views - a.views).slice(0, 8);
  if (related.length < 8) {
    related.push(...(v.track === "HEALTH" ? popular : listed).filter(o => o.id !== v.id && !related.includes(o)).slice(0, 8 - related.length));
  }

  const description = v.blocks.map(b => b.list
    ? `<ul>${b.list.map(item => `<li>${esc(item)}</li>`).join("")}</ul>`
    : `<p>${esc(b.text)}</p>`).join("\n");

  const body = `
<article class="watch">
<div class="wrap">
${breadcrumbs(crumbs)}
<div class="watch-grid${v.vertical ? "" : " watch-wide"}">
<div class="player-col">
<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?rel=0&playsinline=1" title="${esc(v.title)}"  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>
</div>
<div class="watch-copy">
${topic ? `<a class="chip chip-soft" href="/topics/${topic.slug}/">${esc(topic.title)}</a>` : ""}
<h1 dir="auto">${esc(v.title)}</h1>
${v.roman ? `<div class="roman" lang="ur-Latn" dir="ltr"><p class="roman-title">${esc(v.roman)}</p><p>${esc(v.romanSummary)}</p></div>` : ""}
<p class="watch-meta"><time datetime="${v.published.slice(0, 10)}">${urduDate(v.published)}</time> · <span dir="ltr">${clock(v.seconds)}</span></p>
<div class="watch-body" dir="auto">${v.guide ? `<p>${esc(v.guide.summary)}</p>` : description}</div>
${v.guide ? `<a class="guide-jump" href="#guide">مکمل تحریری رہنما پڑھیں ${icon("arrow")}</a>` : ""}
${guide ? `<a class="article-backlink" href="/guides/${guide.slug}/">${icon("student")}<span>${articleOf.has(v.id) ? "یہ ویڈیو اس مکمل رہنما کا حصہ ہے" : "اس بارے میں مکمل رہنما"}: <strong>${esc(guide.title)}</strong></span></a>` : ""}
${shareBar(watchPath(v.id), v.title)}
<div class="watch-actions">
<a class="btn btn-ghost" href="${esc(v.youtubeUrl)}" target="_blank" rel="noopener">یوٹیوب پر کھولیں</a>
<a class="btn btn-ghost" href="${SUBSCRIBE_URL}" target="_blank" rel="noopener" data-event="subscribe_click">سبسکرائب کریں</a>
</div>
<p class="disclaimer">${icon("shield")} یہ عام معلومات ہیں، ڈاکٹر کے مشورے کا متبادل نہیں۔</p>
</div>
</div>
</div>
${v.guide ? `<div class="guide" id="guide">
<p class="kicker">تحریری رہنما</p>
<div class="guide-body">${v.guide.html}</div>
<aside class="guide-sources" aria-labelledby="sources-title">
<h2 id="sources-title">ذرائع</h2>
<ol>${v.guide.sources.map(src => `<li><a href="${esc(src.url)}" target="_blank" rel="noopener" lang="en" dir="ltr">${esc(src.name)}</a></li>`).join("")}</ol>
<p>آخری نظرِ ثانی: <time datetime="${esc(v.guide.reviewed)}">${urduDate(v.guide.reviewed)}</time></p>
</aside>
<p class="disclaimer">${icon("shield")} یہ رہنما عام معلومات کے لیے ہے۔ علاج، دوا یا خوراک میں تبدیلی کے لیے اپنے ڈاکٹر یا فارماسسٹ سے مشورہ کریں۔</p>
</div>` : ""}
</div>
</article>
<section class="section section-tint" aria-labelledby="related">
<div class="wrap">
${sectionHead("یہ ویڈیوز بھی دیکھیں", "related", topic ? { href: `/topics/${topic.slug}/`, label: "پورا موضوع" } : null)}
${videoGrid(related)}
</div>
</section>`;

  return page({
    path: watchPath(v.id),
    canonicalPath: watchPath(v.duplicateOf || v.id),
    title: v.title,
    description: v.guide ? v.guide.summary : v.summary,
    image: v.shareCard || v.poster,
    imageAlt: v.shareCard ? `${v.title}، Mastering Essentials` : v.title,
    ogType: v.guide ? "article" : "video.other",
    schema: [
      ORG,
      {
        "@type": "VideoObject",
        "@id": `${BASE}${watchPath(v.id)}#video`,
        name: v.title,
        ...(v.roman ? { alternateName: v.roman } : {}),
        description: truncate(plainSummary(v.blocks) || v.title, 2000),
        thumbnailUrl: [...new Set([v.poster, thumb(v.id)])],
        uploadDate: v.published,
        duration: isoDuration(v.seconds),
        embedUrl: `https://www.youtube.com/embed/${v.id}`,
        url: `${BASE}${watchPath(v.id)}`,
        inLanguage: "ur",
        publisher: { "@id": `${BASE}/#organization` },
        ...(v.views ? { interactionStatistic: { "@type": "InteractionCounter", interactionType: { "@type": "WatchAction" }, userInteractionCount: v.views } } : {})
      },
      ...(v.guide ? [{
        "@type": "Article",
        "@id": `${BASE}${watchPath(v.id)}#guide`,
        headline: v.title,
        description: v.guide.summary,
        inLanguage: "ur",
        datePublished: v.guide.reviewed,
        dateModified: v.guide.reviewed,
        wordCount: v.guide.words,
        image: v.poster,
        author: { "@id": "https://fauwadahmed.com/#person" },
        publisher: { "@id": `${BASE}/#organization` },
        mainEntityOfPage: `${BASE}${watchPath(v.id)}`,
        video: { "@id": `${BASE}${watchPath(v.id)}#video` },
        citation: v.guide.sources.map(src => src.url)
      }] : []),
      breadcrumbSchema(crumbs)
    ],
    body
  });
}

function articleCards(list) {
  return `<ul class="article-grid">${list.map(a => {
    const cover = byId.get(a.videoIds[0]);
    return `<li><a class="article-card" href="/guides/${a.slug}/">
<span class="article-thumb"><img src="${cover.poster}" alt="" width="480" height="360" loading="lazy"></span>
<span class="article-text"><span class="kicker">مکمل رہنما · ${urduDigits(a.videoIds.length)} ویڈیوز</span><strong>${esc(a.title)}</strong><span>${esc(a.summary)}</span></span>
</a></li>`;
  }).join("\n")}</ul>`;
}

function inlineVideo(id) {
  const v = byId.get(id);
  if (!v) return ""; // no longer public
  return `<figure class="inline-video">
<a class="inline-thumb" href="${watchPath(v.id)}" tabindex="-1" aria-hidden="true"><img src="${thumb(v.id)}" alt="" width="480" height="360" loading="lazy"></a>
<figcaption><strong dir="auto">${esc(v.title)}</strong><span dir="ltr">${clock(v.seconds)}</span><a href="${watchPath(v.id)}">${v.guide ? "ویڈیو کا صفحہ اور تحریری رہنما" : "ویڈیو کا صفحہ"} ${icon("arrow")}</a></figcaption>
</figure>`;
}

function videoSchema(v) {
  return {
    "@type": "VideoObject",
    name: v.title,
    description: truncate(plainSummary(v.blocks) || v.title, 500),
    thumbnailUrl: [...new Set([v.poster, thumb(v.id)])],
    uploadDate: v.published,
    duration: isoDuration(v.seconds),
    embedUrl: `https://www.youtube.com/embed/${v.id}`
  };
}

function articlePage(a) {
  const path = `/guides/${a.slug}/`;
  const topic = healthTopics.find(t => t.slug === a.topic);
  const crumbs = [{ name: "ہوم", path: "/" }, { name: "مکمل رہنما", path: "/guides/" }, { name: a.title, path }];
  const html = renderMarkdown(a.markdown, { embed: inlineVideo, headingIds: true });
  const toc = [...html.matchAll(/<h2 id="(s\d+)">(.*?)<\/h2>/g)];
  const minutes = Math.max(3, Math.round(a.words / 180));
  const vids = a.videoIds.map(id => byId.get(id));
  const body = `
<article class="article">
<div class="wrap">
${breadcrumbs(crumbs)}
<header class="article-head">
<p class="kicker">مکمل رہنما · ${urduDigits(minutes)} منٹ مطالعہ · ${urduDigits(vids.length)} ویڈیوز</p>
<h1>${esc(a.title)}</h1>
${a.roman ? `<div class="roman" lang="ur-Latn" dir="ltr"><p class="roman-title">${esc(a.roman)}</p><p>${esc(a.romanSummary)}</p></div>` : ""}
<p class="lede">${esc(a.summary)}</p>
<p class="byline"><a href="https://fauwadahmed.com/">فواد احمد</a> · <span lang="en" dir="ltr">Mastering Essentials</span> · آخری نظرِ ثانی: <time datetime="${esc(a.reviewed)}">${urduDate(a.reviewed)}</time></p>
${shareBar(path, a.title)}
</header>
<div class="article-layout">
<nav class="toc" aria-labelledby="toc-title"><h2 id="toc-title">اس رہنما میں</h2><ol>${toc.map(([, id, text]) => `<li><a href="#${id}">${text}</a></li>`).join("")}</ol></nav>
<div class="article-body guide-body">${html}
<aside class="guide-sources" aria-labelledby="sources-title">
<h2 id="sources-title">ذرائع</h2>
<ol>${a.sources.map(src => `<li><a href="${esc(src.url)}" target="_blank" rel="noopener" lang="en" dir="ltr">${esc(src.name)}</a></li>`).join("")}</ol>
<p>آخری نظرِ ثانی: <time datetime="${esc(a.reviewed)}">${urduDate(a.reviewed)}</time></p>
</aside>
<p class="disclaimer">${icon("shield")} یہ رہنما عام معلومات کے لیے ہے، ڈاکٹر کے معائنے کا متبادل نہیں۔ ہنگامی صورت میں فوراً قریبی ہسپتال جائیں۔</p>
</div>
</div>
</div>
</article>
<section class="section section-tint" aria-labelledby="all-videos">
<div class="wrap">
${sectionHead("اس رہنما کی تمام ویڈیوز", "all-videos", topic ? { href: `/topics/${topic.slug}/`, label: topic.title } : null)}
${videoGrid(vids)}
</div>
</section>`;
  return page({
    path,
    title: a.title,
    description: a.summary,
    image: byId.get(a.videoIds[0]).poster,
    ogType: "article",
    schema: [
      ORG,
      {
        "@type": "Article",
        "@id": `${BASE}${path}#article`,
        headline: a.title,
        ...(a.roman ? { alternativeHeadline: a.roman } : {}),
        description: a.summary,
        inLanguage: "ur",
        datePublished: a.published || a.reviewed,
        dateModified: a.reviewed,
        wordCount: a.words,
        image: byId.get(a.videoIds[0]).poster,
        author: { "@id": "https://fauwadahmed.com/#person" },
        publisher: { "@id": `${BASE}/#organization` },
        mainEntityOfPage: `${BASE}${path}`,
        citation: a.sources.map(src => src.url),
        video: vids.map(videoSchema)
      },
      breadcrumbSchema(crumbs)
    ],
    body
  });
}

function articlesIndexPage() {
  const crumbs = [{ name: "ہوم", path: "/" }, { name: "مکمل رہنما", path: "/guides/" }];
  return page({
    path: "/guides/",
    title: "مکمل رہنما: صحت کے اہم موضوعات تفصیل سے",
    description: "صحت کے اہم موضوعات پر تفصیلی اردو رہنما، ہر ایک میں مختصر ویڈیوز اور معتبر ذرائع کے حوالے۔",
    schema: [ORG, breadcrumbSchema(crumbs)],
    body: `<section class="page-head"><div class="wrap">
${breadcrumbs(crumbs)}
<h1>مکمل رہنما</h1>
<p class="lede">ایک موضوع، پوری بات۔ ہر رہنما میں متعلقہ مختصر ویڈیوز اور معتبر ذرائع کے حوالے شامل ہیں۔</p>
</div></section>
<section class="section section-tight"><div class="wrap">${articleCards(newestArticles)}</div></section>`
  });
}

function libraryPage() {
  const filters = [
    `<button type="button" class="chip" data-filter="all" aria-pressed="true">سب</button>`,
    ...healthTopics.map(t => `<button type="button" class="chip" data-filter="topic:${t.slug}" aria-pressed="false">${esc(t.title)}</button>`),
    `<button type="button" class="chip" data-filter="track:MPH" aria-pressed="false">پبلک ہیلتھ</button>`,
    `<button type="button" class="chip" data-filter="track:MHA_MBA" aria-pressed="false">ہیلتھ کیئر مینجمنٹ</button>`
  ].join("");
  const crumbs = [{ name: "ہوم", path: "/" }, { name: "تمام ویڈیوز", path: "/videos/" }];
  const ordered = listed.map((v, i) => ({ v, i }));
  const body = `
<section class="page-head">
<div class="wrap">
${breadcrumbs(crumbs)}
<h1>ویڈیو لائبریری</h1>
<p class="lede">${urduDigits(listed.length)} مختصر اردو ویڈیوز۔ موضوع چنیں یا تلاش کریں۔</p>
<div class="library-tools">
<div class="library-search">${icon("search")}<label class="sr-only" for="library-q">ویڈیو تلاش کریں</label><input id="library-q" type="search" placeholder="مثلاً: بخار، شوگر، blood pressure…" autocomplete="off"></div>
<label class="sort"><span>ترتیب</span><select id="library-sort"><option value="new">تازہ ترین</option><option value="popular">سب سے زیادہ دیکھی گئی</option></select></label>
</div>
<div class="chips filters" role="group" aria-label="موضوع">${filters}</div>
</div>
</section>
<section class="section section-tight">
<div class="wrap">
<p class="library-status" id="library-status" aria-live="polite"></p>
<ul class="article-grid" id="library-guides" aria-label="مکمل رہنما" hidden>${newestArticles.map(a => `<li data-title="${esc(a.title)}" data-roman="${esc(a.roman || "")}" hidden><a class="article-card" href="/guides/${a.slug}/"><span class="article-text"><span class="kicker">مکمل رہنما</span><strong>${esc(a.title)}</strong><span>${esc(a.summary)}</span></span></a></li>`).join("\n")}</ul>
<ul class="vgrid" id="library-grid">${ordered.map(({ v, i }) => videoCard(v, { showTopic: true }).replace("<li ", `<li data-order="${i}" data-views="${v.views}" `)).join("\n")}</ul>
<p class="library-empty" id="library-empty" hidden>کوئی ویڈیو نہیں ملی۔ کوئی اور لفظ آزمائیں۔</p>
<div class="center"><button class="btn btn-ghost" type="button" id="library-more" hidden>مزید ویڈیوز</button></div>
</div>
</section>`;
  return page({
    path: "/videos/",
    title: "تمام ویڈیوز: صحت پر اردو ویڈیو لائبریری",
    description: `${listed.length} مختصر اردو ویڈیوز: بچوں کی صحت، دوائیں، غذائیت، گھر کی حفاظت، عام بیماریاں، پبلک ہیلتھ اور ہیلتھ کیئر مینجمنٹ۔`,
    schema: [ORG, breadcrumbSchema(crumbs)],
    body
  });
}

// Legal pages are in English (with an Urdu summary) so they can be reviewed by
// Google's YouTube API Services team; keep them in step with refresh-catalog.mjs.
const LEGAL_UPDATED = "October 25, 2026";
const LEGAL_CONTACT = "info@masteringseries.com";

function legalPage({ path, title, description, summary, sections }) {
  const crumbs = [{ name: "ہوم", path: "/" }, { name: title, path }];
  return page({
    path,
    title,
    description,
    schema: [ORG, breadcrumbSchema(crumbs)],
    body: `<section class="page-head"><div class="wrap">
${breadcrumbs(crumbs)}
<h1>${esc(title)}</h1>
<p class="lede">${summary}</p>
</div></section>
<section class="section section-tight"><div class="wrap">
<div class="legal-body" lang="en" dir="ltr">
<p><strong>Last updated: ${LEGAL_UPDATED}</strong></p>
${sections}
</div>
</div></section>`
  });
}

function privacyPage() {
  return legalPage({
    path: "/privacy/",
    title: "پرائیویسی پالیسی",
    description: "Mastering Essentials privacy policy: what we collect, how we use YouTube API Services, analytics, and how to contact us.",
    summary: "خلاصہ: ہم آپ کا نام، ای میل یا کوئی اکاؤنٹ نہیں مانگتے۔ ویڈیوز کی معلومات ہمارے اپنے یوٹیوب چینل سے یوٹیوب API کے ذریعے روزانہ تازہ کی جاتی ہیں۔ ویب سائٹ کے استعمال کو سمجھنے کے لیے ہم Google Analytics استعمال کرتے ہیں۔ تفصیل نیچے انگریزی میں ہے۔",
    sections: `
<h2>Who we are</h2>
<p>Mastering Essentials (masteringessentials.com) is a free Urdu health-information website run by Nusrat Wali Ventures LLC. Contact: <a href="mailto:${LEGAL_CONTACT}">${LEGAL_CONTACT}</a>.</p>

<h2>Information we collect from you</h2>
<p>The site has no accounts, sign-up forms or comment boxes. We do not ask for or store your name, email address or contact details.</p>

<h2 id="youtube-api-services">YouTube API Services</h2>
<p>This website uses YouTube API Services. By using the site you also agree to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>, and Google's handling of data is described in the <a href="http://www.google.com/policies/privacy" target="_blank" rel="noopener">Google Privacy Policy</a>.</p>
<ul>
<li><strong>What we access:</strong> our backend reads the uploads playlist, details and publication status of the videos on our own Mastering Essentials YouTube channel, using credentials authorized by the channel owner. We keep and publish only videos reported as public. We never request access to a visitor's Google or YouTube account.</li>
<li><strong>What we store:</strong> for each public video on our channel, its video ID, title, description, publish time, duration, view count, orientation (vertical or horizontal), the size of the thumbnail image to show, and whether it is a Short or a regular video. Topic and category assignments are our own.</li>
<li><strong>How we use and disclose it:</strong> to build the video pages and lists on this site, to sort videos by popularity, and to provide page metadata and sitemap entries to search engines. This information is published on this website and served through our hosting provider, Cloudflare. YouTube and Google provide the thumbnails and the embedded player.</li>
<li><strong>Refresh and deletion:</strong> this information is refreshed from the YouTube Data API every day. A video that is no longer public on YouTube is removed from the site at the next daily refresh.</li>
<li><strong>Selling:</strong> we do not sell YouTube API data.</li>
</ul>
<p>Watch pages load YouTube's embedded player in privacy-enhanced mode. When a watch page loads, basic device and request information is shared with YouTube so it can show the player. Playing a video shares more information with YouTube. YouTube may use cookies or similar technologies and may show third-party content, including advertisements, in the player, as described in the Google Privacy Policy. This site never asks visitors to authorize access to their Google account. If you have connected any app to your Google account, you can review or remove it in <a href="https://security.google.com/settings/security/permissions" target="_blank" rel="noopener">Google security settings</a>.</p>

<h2>Analytics and site monitoring</h2>
<ul>
<li><strong>Google Analytics:</strong> we use Google Analytics to understand and improve how the site is used. It receives page addresses, referring sites, approximate location derived from your IP address, device and browser details, and interactions such as search terms, topic filters, Subscribe clicks and social-link clicks. Google Analytics uses cookies or similar identifiers. You can opt out with the <a href="https://tools.google.com/dlpage/gaoptout" target="_blank" rel="noopener">Google Analytics opt-out add-on</a>.</li>
<li><strong>Site monitoring:</strong> our own monitoring service at msdrills.com receives page-speed measurements and counts of clicks that open YouTube. Each click record contains the site name, the type of event and a random ID, but no name, email address or account. Like any website, the service and its providers may process ordinary request details, such as IP address and browser type, for delivery and security.</li>
</ul>

<h2>Your choices and deletion requests</h2>
<p>You can block or delete cookies in your browser settings. We do not keep user accounts. To ask about or request deletion of data we control, email <a href="mailto:${LEGAL_CONTACT}">${LEGAL_CONTACT}</a>. Where we can identify the data, we will delete it within 7 days. This does not delete information held separately by YouTube or Google.</p>

<h2>Children</h2>
<p>The site offers general health information for families. We do not knowingly collect personal information from children.</p>

<h2>Changes</h2>
<p>If this policy changes, we will update this page and the date above.</p>
<p>See also our <a href="/terms/">Terms of Use</a>.</p>`
  });
}

function termsPage() {
  return legalPage({
    path: "/terms/",
    title: "شرائطِ استعمال",
    description: "Mastering Essentials terms of use, including the YouTube Terms of Service for embedded videos.",
    summary: "خلاصہ: یہ ویب سائٹ عام صحت کی معلومات کے لیے ہے، ڈاکٹر کے مشورے کا متبادل نہیں۔ ویڈیوز یوٹیوب سے دکھائی جاتی ہیں، اس لیے ان کے استعمال پر یوٹیوب کی شرائط بھی لاگو ہوتی ہیں۔ تفصیل نیچے انگریزی میں ہے۔",
    sections: `
<h2>About these terms</h2>
<p>These terms apply to masteringessentials.com, run by Nusrat Wali Ventures LLC. By using the site you agree to them.</p>

<h2>Health information, not medical advice</h2>
<p>The videos and guides are general health information. They are not a substitute for advice from a doctor or other qualified health professional. In an emergency, go to the nearest hospital straight away.</p>

<h2>YouTube</h2>
<p>masteringessentials.com uses YouTube API Services. By using this site, you agree to be bound by the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube Terms of Service</a>. Google's handling of data is described in the <a href="http://www.google.com/policies/privacy" target="_blank" rel="noopener">Google Privacy Policy</a>. How this site uses YouTube API Services is explained in our <a href="/privacy/#youtube-api-services">Privacy Policy</a>.</p>

<h2>Our content</h2>
<p>The text, guides and our own videos belong to Mastering Essentials. You may share links to any page. Please do not republish our content without permission.</p>

<h2>Links to other sites</h2>
<p>We link to sources and to other websites. We are not responsible for their content or privacy practices.</p>

<h2>Contact</h2>
<p>Questions about these terms: <a href="mailto:${LEGAL_CONTACT}">${LEGAL_CONTACT}</a>.</p>`
  });
}

function notFoundPage() {
  return page({
    path: "/404.html",
    title: "صفحہ نہیں ملا",
    description: "یہ صفحہ موجود نہیں۔",
    body: `<section class="page-head page-404"><div class="wrap">
<h1>یہ صفحہ نہیں ملا</h1>
<p class="lede">ہو سکتا ہے یہ لنک پرانا ہو۔ نیچے سے تلاش کریں یا ہوم پیج پر جائیں۔</p>
<form class="hero-search" action="/videos/" role="search">${icon("search")}<label class="sr-only" for="nf-q">تلاش</label><input id="nf-q" name="q" type="search" placeholder="مثلاً: بخار، شوگر…"><button type="submit">تلاش کریں</button></form>
<p><a class="btn btn-ghost" href="/">ہوم پیج</a></p>
</div></section>`
  }).replace('<meta name="robots" content="index, follow, max-image-preview:large, max-video-preview:-1">', '<meta name="robots" content="noindex">');
}

// ---------- write ----------

pages.set("/", homePage());
for (const t of healthTopics) {
  const list = t.ids.map(id => byId.get(id)).sort((a, b) => b.published.localeCompare(a.published));
  pages.set(`/topics/${t.slug}/`, collectionPage({
    path: `/topics/${t.slug}/`, title: t.title, seoTitle: t.seoTitle, roman: t.roman, description: t.description, list,
    featured: newestArticles.filter(a => a.topic === t.slug).slice(0, 6),
    crumbs: [{ name: "ہوم", path: "/" }, { name: t.title, path: `/topics/${t.slug}/` }]
  }));
}
for (const t of studentTopics) {
  pages.set(`/topics/${t.slug}/`, collectionPage({
    path: `/topics/${t.slug}/`, title: t.title, seoTitle: t.seoTitle, description: t.description,
    list: t.ids.map(id => byId.get(id)),
    crumbs: [{ name: "ہوم", path: "/" }, { name: "طلبہ کے لیے", path: "/#students" }, { name: t.title, path: `/topics/${t.slug}/` }]
  }));
}
for (const p of learnPaths) {
  pages.set(`/learn/${p.slug}/`, collectionPage({
    path: `/learn/${p.slug}/`, title: p.title, description: p.description, ordered: true,
    list: p.ids.map(id => byId.get(id)),
    crumbs: [{ name: "ہوم", path: "/" }, { name: "طلبہ کے لیے", path: "/#students" }, { name: p.title, path: `/learn/${p.slug}/` }]
  }));
}
if (articles.size) {
  pages.set("/guides/", articlesIndexPage());
  for (const a of articles.values()) pages.set(`/guides/${a.slug}/`, articlePage(a));
}
pages.set("/videos/", libraryPage());
for (const v of videos) pages.set(watchPath(v.id), watchPage(v));
pages.set("/privacy/", privacyPage());
pages.set("/terms/", termsPage());

await rm(OUT, { recursive: true, force: true });
await cp("assets", `${OUT}/assets`, { recursive: true });
for (const [path, html] of pages) {
  const dir = `${OUT}${path}`;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}index.html`, html);
}
await writeFile(`${OUT}/404.html`, notFoundPage());

// Sitemap with video extension so Google can index each watch page as a video.
const newest = list => list.map(v => v.published).sort().at(-1).slice(0, 10);
const lastmod = new Map([["/", newest(videos)], ["/videos/", newest(videos)]]);
for (const c of [...healthTopics, ...studentTopics]) lastmod.set(`/topics/${c.slug}/`, newest(c.ids.map(id => byId.get(id))));
for (const p of learnPaths) lastmod.set(`/learn/${p.slug}/`, newest(p.ids.map(id => byId.get(id))));
for (const a of articles.values()) lastmod.set(`/guides/${a.slug}/`, a.reviewed);
if (articles.size) lastmod.set("/guides/", [...articles.values()].map(a => a.reviewed).sort().at(-1));
lastmod.set("/privacy/", "2026-10-25");
lastmod.set("/terms/", "2026-10-25");
const xml = s => esc(s);
const videoAt = new Map(videos.map(v => [watchPath(v.id), v]));
// Re-uploaded copies canonical to the original, so they stay out of the sitemap.
const urls = [...pages.keys()].filter(path => !videoAt.get(path)?.duplicateOf).map(path => {
  const v = videoAt.get(path);
  return `<url><loc>${BASE}${path}</loc><lastmod>${v ? (v.guide?.reviewed || v.published.slice(0, 10)) : lastmod.get(path)}</lastmod>${v ? `
<video:video><video:thumbnail_loc>${v.poster}</video:thumbnail_loc><video:title>${xml(v.title)}</video:title><video:description>${xml(truncate(plainSummary(v.blocks) || v.title, 2000))}</video:description><video:player_loc>https://www.youtube.com/embed/${v.id}</video:player_loc><video:duration>${v.seconds}</video:duration><video:publication_date>${v.published}</video:publication_date></video:video>` : ""}</url>`;
}).join("\n");
await writeFile(`${OUT}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
${urls}
</urlset>
`);

for (const file of ["robots.txt", "_headers", "CNAME", "480d12e8721d8f08c1cd7f7841c38f28.txt", "BingSiteAuth.xml"]) await cp(file, `${OUT}/${file}`);
// Old id URLs → slug URLs. They go BEFORE the hand-written rules: Pages counts every rule
// after the first dynamic one (":slug", "*") against its 100-rule dynamic limit and
// silently ignores the rest; static rules ahead of them get the 2,000-rule allowance.
const moved = videos.filter(v => slugOf.has(v.id));
// 302, not 301: a video that is private today may be public again tomorrow.
const goneRules = [...gone].flatMap(id => [id, slugInfo[id]?.slug].filter(Boolean).flatMap(seg => {
  const to = goneTopic.has(id) ? `/topics/${goneTopic.get(id)}/` : "/videos/";
  return [`/videos/${seg}/ ${to} 302`, `/videos/${seg} ${to} 302`];
}));
await writeFile(`${OUT}/_redirects`, `# Generated by build-site.mjs from data/video-slugs.json\n${moved.map(v =>
  `/videos/${v.id}/ ${watchPath(v.id)} 301\n/videos/${v.id} ${watchPath(v.id)} 301`).join("\n")}\n${goneRules.join("\n")}\n\n${await readFile("_redirects", "utf8")}`);
await cp("data/shorts.json", `${OUT}/data/shorts.json`);

if (gone.size) console.warn(`build-site: ${gone.size} videos are no longer public and were left out: ${[...gone].join(" ")}`);
const unplaced = health.filter(v => !v.topic);
if (unplaced.length) console.warn(`build-site: ${unplaced.length} health videos have no topic yet (add them to data/health-topics.json): ${unplaced.map(v => v.id).join(" ")}`);
const noSlug = videos.filter(v => !slugOf.has(v.id));
if (noSlug.length) console.warn(`build-site: ${noSlug.length} videos have no slug yet (add them to data/video-slugs.json): ${noSlug.map(v => v.id).join(" ")}`);
const noCard = health.filter(v => !v.shareCard);
if (noCard.length) console.warn(`build-site: ${noCard.length} health videos have no share card (run scripts/make-share-cards.mjs)`);
console.log(`build-site: ${guides.size} written guides, ${articles.size} topic articles (${queued.length} queued${queued.length ? `, ${queued[0]} to ${queued.at(-1)}` : ""}), ${moved.length} slug redirects, ${shareCards.size} share cards`);
console.log(`build-site: ${pages.size} pages (${videos.length} watch pages) in ${OUT}/`);
