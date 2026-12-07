// Adapted from Vibe Reading, copyright (c) 2026 aaaddress1. See licenses/Vibe-Reading-MIT.txt.
function lineCompare(a, b) {
  const dy = b.y - a.y;
  return Math.abs(dy) > 2 ? dy : a.startX - b.startX;
}

function median(nums) {
  if (!nums.length) return 0;
  const a = nums.slice().sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

// Median of [value, weight] pairs.
function weightedMedian(pairs) {
  const a = pairs.filter(p => p[1] > 0).sort((x, y) => x[0] - y[0]);
  const total = a.reduce((s, p) => s + p[1], 0);
  let acc = 0;
  for (const [v, w] of a) { acc += w; if (acc >= total / 2) return v; }
  return a.length ? a[a.length - 1][0] : 0;
}

function makeLine(items, fallbackY) {
  const sorted = items.slice().sort((a, b) => a.transform[4] - b.transform[4]);
  const starts  = sorted.map(it => it.transform[4]);
  const ends    = sorted.map(it => it.transform[4] + (it.width || 0));
  // Weight baseline and glyph height by character count: a superscript like
  // "day⁻¹" arrives as several tiny items and, with a plain median, drags the
  // line's y up and its fontH down — which then reads as a paragraph break.
  const weight = it => Math.max(1, it.str.trim().length);
  return {
    y: weightedMedian(sorted.map(it => [it.transform[5], weight(it)])) || fallbackY,
    startX: Math.min(...starts),
    endX: Math.max(...ends),
    fontH: weightedMedian(sorted.map(it => [it.height || 10, weight(it)])) || 10,
    items: sorted,
    text: sorted.map(it => it.str).join(' ').replace(/\s+/g, ' ').trim(),
  };
}

// splitGaps: cut a row into separate line fragments at wide horizontal gaps
// (column gutters). Off for text inside a single-column layout box, where a
// wide gap is just justified spacing (e.g. after "tasks.  However,").
export function buildVisualLines(its, splitGaps = true) {
  const fontH = median(its.map(it => it.height || 10)) || 10;
  const rowTolerance = Math.max(3, fontH * 0.45);
  const sorted = its.slice().sort((a, b) => {
    const dy = b.transform[5] - a.transform[5];
    return Math.abs(dy) > rowTolerance ? dy : a.transform[4] - b.transform[4];
  });

  const rows = [];
  let row = { y: sorted[0].transform[5], items: [sorted[0]] };
  for (let i = 1; i < sorted.length; i++) {
    const y = sorted[i].transform[5];
    if (Math.abs(y - row.y) <= rowTolerance) row.items.push(sorted[i]);
    else { rows.push(row); row = { y, items: [sorted[i]] }; }
  }
  rows.push(row);

  const minX = Math.min(...its.map(it => it.transform[4]));
  const maxX = Math.max(...its.map(it => it.transform[4] + (it.width || 0)));
  const pageW = maxX - minX;
  const gapThreshold = splitGaps ? Math.max(12, fontH * 1.15, pageW * 0.022) : Infinity;

  const lines = [];
  for (const r of rows) {
    const rowItems = r.items.slice().sort((a, b) => a.transform[4] - b.transform[4]);
    let frag = [rowItems[0]];
    let lastEnd = rowItems[0].transform[4] + (rowItems[0].width || 0);
    for (let i = 1; i < rowItems.length; i++) {
      const it = rowItems[i];
      const x = it.transform[4];
      const end = x + (it.width || 0);
      if (x - lastEnd > gapThreshold) {
        const line = makeLine(frag, r.y);
        if (line.text) lines.push(line);
        frag = [];
      }
      frag.push(it);
      lastEnd = Math.max(lastEnd, end);
    }
    const line = makeLine(frag, r.y);
    if (line.text) lines.push(line);
  }

  return lines.sort(lineCompare);
}

function detectTwoColumnLines(lines) {
  if (lines.length < 10) return { twoColumn: false };

  const minX = Math.min(...lines.map(l => l.startX));
  const maxX = Math.max(...lines.map(l => l.endX));
  const pageW = maxX - minX;
  if (pageW < 50) return { twoColumn: false };

  const bodyLines = lines.filter(l =>
    l.text.length >= 16 &&
    (l.endX - l.startX) > pageW * 0.18);
  if (bodyLines.length < 10) return { twoColumn: false };

  const n = bodyLines.length;
  let best = null;
  for (let gx = minX + pageW * 0.35; gx <= minX + pageW * 0.65; gx += 4) {
    let cross = 0, leftN = 0, rightN = 0;
    for (const l of bodyLines) {
      if (l.startX < gx && l.endX > gx) cross++;
      else if (l.endX <= gx) leftN++;
      else rightN++;
    }
    if (leftN > n * 0.15 && rightN > n * 0.15) {
      const score = cross + Math.abs(leftN - rightN) * 0.1;
      if (!best || score < best.score) best = { x: gx, cross, leftN, rightN, score };
    }
  }

  if (!best || best.cross > Math.max(4, n * 0.30)) return { twoColumn: false };

  const leftLines = bodyLines.filter(l => l.endX <= best.x);
  const rightLines = bodyLines.filter(l => l.startX >= best.x);
  const leftCenter = median(leftLines.map(l => (l.startX + l.endX) / 2));
  const rightCenter = median(rightLines.map(l => (l.startX + l.endX) / 2));
  if (rightCenter - leftCenter < pageW * 0.25) return { twoColumn: false };

  return { twoColumn: true, splitX: best.x, pageW };
}

function classifyLine(line, splitX, tol) {
  if (line.startX < splitX - tol && line.endX > splitX + tol) return 'full';
  return (line.startX + line.endX) / 2 < splitX ? 'left' : 'right';
}

export function readingBlocksFromLines(lines) {
  const layout = detectTwoColumnLines(lines);
  if (!layout.twoColumn) return [lines.slice().sort(lineCompare)];

  const tol = Math.max(6, layout.pageW * 0.015);
  const annotated = lines
    .map(l => Object.assign({}, l, { column: classifyLine(l, layout.splitX, tol) }))
    .sort(lineCompare);

  const blocks = [];
  let zone = [];

  function flushZone() {
    if (!zone.length) return;
    const left = zone.filter(l => l.column === 'left').sort(lineCompare);
    const right = zone.filter(l => l.column === 'right').sort(lineCompare);
    if (left.length && right.length) {
      blocks.push(left, right);
    } else {
      blocks.push(zone.slice().sort(lineCompare));
    }
    zone = [];
  }

  for (let i = 0; i < annotated.length; i++) {
    const line = annotated[i];
    if (line.column !== 'full') {
      zone.push(line);
      continue;
    }

    flushZone();
    const fullRun = [line];
    while (i + 1 < annotated.length && annotated[i + 1].column === 'full') {
      fullRun.push(annotated[++i]);
    }
    blocks.push(fullRun.sort(lineCompare));
  }
  flushZone();

  return blocks.filter(b => b.length);
}
