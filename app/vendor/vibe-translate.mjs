// Adapted from Vibe Reading, copyright (c) 2026 aaaddress1. See licenses/Vibe-Reading-MIT.txt.
const CHUNK_CHARS = 300;
const LEAKED_TAG = /<\/?[a-z]+\d+>?/i;
const LEAKED_TAGS = new RegExp(LEAKED_TAG.source, 'gi');
const NO_SPACE_JOIN = new Set(['zh-Hant', 'zh-Hans', 'ja']);

function splitSentences(text, lang) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    try {
      const seg = new Intl.Segmenter(lang || 'en', { granularity: 'sentence' });
      return Array.from(seg.segment(text), s => s.segment.trim()).filter(Boolean);
    } catch (_) {}
  }
  return text.split(/(?<=[.!?。！？])\s+/).map(s => s.trim()).filter(Boolean);
}

function groupSentences(sentences) {
  const groups = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > CHUNK_CHARS) { groups.push(cur); cur = s; }
    else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) groups.push(cur);
  return groups;
}

const hasLeak = (src, out) => LEAKED_TAG.test(out) && !LEAKED_TAG.test(src);

export async function translateChunked(trans, text, signal) {
  const joiner = NO_SPACE_JOIN.has(trans.targetLang) ? '' : ' ';
  const sentences = splitSentences(text, trans.sourceLang);
  const out = [];
  for (const group of groupSentences(sentences)) {
    let res = await trans.t.translate(group, { signal });
    if (hasLeak(group, res)) {
      const parts = [];
      for (const s of splitSentences(group, trans.sourceLang)) {
        let r = await trans.t.translate(s, { signal });
        if (hasLeak(s, r)) r = r.replace(LEAKED_TAGS, '').replace(/\s{2,}/g, ' ').trim();
        parts.push(r);
      }
      res = parts.join(joiner);
    }
    out.push(res.trim());
  }
  return out.join(joiner);
}
