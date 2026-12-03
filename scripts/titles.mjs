// Shared by build-site.mjs and make-share-cards.mjs so the page title and the share card match.

const BRAND_SUFFIX = /\s*\|\s*Mastering Essentials\s*$/i;
// Our own production labels that leaked into some early YouTube titles: "Script 3 — ", "Short 5 ".
const LABEL_PREFIX = /^(?:Script|Short)\s*\d+\s*[—–-]?\s*/i;
// Channel tails such as "| اردو", "| اردو میں آسان", "| اردو Accounting". The whole site is Urdu.
const URDU_TAIL = /\s*\|\s*اردو[^|]*$/;
const SENTENCE_END = ".؟?۔";

// Clean a raw YouTube title for use as a page title and H1.
// Some early uploads have the description glued onto the title, a "Script N —" label,
// a "| Mastering Essentials" suffix, or were cut at 50 characters before that suffix.
export function cleanTitle(raw) {
  let title = String(raw).replace(/#\S+/g, "").replace(/\s+/g, " ").trim();

  const branded = title.match(BRAND_SUFFIX);
  if (branded) {
    title = title.slice(0, branded.index);
    // The old upload tool cut the title at 50 characters, often mid-word. Drop the partial word.
    if (title.length >= 50) title = title.replace(/\s+\S*$/, "");
  }
  title = title.replace(LABEL_PREFIX, "").replace(URDU_TAIL, "").trim();

  // Description glued on without a space after the first sentence: keep the first sentence.
  for (let i = 0; i < title.length - 1; i++) {
    if (SENTENCE_END.includes(title[i]) && !/\s/.test(title[i + 1]) && !/\d\.\d/.test(title.slice(i - 1, i + 2))) {
      title = title.slice(0, i + 1);
      break;
    }
  }
  // Or glued on after an emoji: keep the text before it.
  const emoji = title.search(/\s*\p{Extended_Pictographic}/u);
  if (emoji > 0) title = title.slice(0, emoji);

  // Still long and more than one sentence: keep the first.
  if (title.length > 65) {
    const m = title.match(/^(.{20,}?[.؟?۔])\s/);
    if (m) title = m[1];
  }
  return title.replace(/[\s.۔,،:;–—-]+$/, "").trim();
}
