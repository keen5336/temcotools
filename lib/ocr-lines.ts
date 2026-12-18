// Find runs of similarly sized, aligned characters. Small captions such as
// "Serial" can change how Tesseract interprets the first letter of the ID.
type Box = { x: number; y: number; w: number; h: number };
type Line = Box & { count: number; rise: number };

function detect(gray: Uint8Array, width: number, height: number, contrast: number): Line[] {
  // Bound the connected-component search, even on a noisy camera frame.
  const step = Math.ceil(Math.max(width, height) / 900);
  if (!step || width < 40 || height < 10 || gray.length !== width * height) return [];
  const w = Math.ceil(width / step), h = Math.ceil(height / step);
  const ink = new Uint8Array(w * h);
  const sums = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 0; x < w; x++) {
      sum += gray[(y * width + x) * step];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + sum;
    }
  }
  // Compare ink with the local background to handle shadows on gray plates.
  for (let y = 0; y < h; y++) {
    const top = Math.max(0, y - 18), bottom = Math.min(h, y + 19);
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - 18), r = Math.min(w, x + 19);
      const sum = sums[bottom * (w + 1) + r] - sums[top * (w + 1) + r]
        - sums[bottom * (w + 1) + l] + sums[top * (w + 1) + l];
      if ((gray[(y * width + x) * step] + contrast) * (r - l) * (bottom - top) < sum) ink[y * w + x] = 1;
    }
  }

  const stack = new Int32Array(w * h);
  const letters: Box[] = [];
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i]) continue;
    let left = w, right = 0, top = h, bottom = 0, n = 1;
    stack[0] = i;
    ink[i] = 0;
    while (n) {
      const p = stack[--n], x = p % w, y = Math.floor(p / w);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let j = Math.max(0, y - 1); j <= Math.min(h - 1, y + 1); j++)
        for (let k = Math.max(0, x - 1); k <= Math.min(w - 1, x + 1); k++) {
          const q = j * w + k;
          if (ink[q]) { ink[q] = 0; stack[n++] = q; }
        }
    }
    const bh = bottom - top + 1, bw = right - left + 1;
    if (bh >= 10 && bw >= bh * 0.14 && bw <= bh * 1.6)
      letters.push({ x: left, y: top, w: bw, h: bh });
    if (letters.length > 800) return [];
  }

  const lines: Box[][] = [];
  for (const b of letters.sort((a, b) => a.x - b.x)) {
    const line = lines.find(row => {
      const prev = row[row.length - 1];
      const gap = b.x - prev.x - prev.w;
      return gap >= -Math.max(2, b.h * 0.18) && gap < b.h * 0.65 && Math.abs(b.h - row[0].h) <= b.h * 0.24 &&
        Math.abs(b.y - prev.y) < b.h * 0.46;
    });
    if (line) line.push(b);
    else lines.push([b]);
  }

  const boxes: Line[] = [];
  for (const row of lines) {
    if (row.length < 6 || row.length > 32) continue;
    const first = row[0], last = row[row.length - 1];
    const top = Math.min(...row.map(b => b.y)), bottom = Math.max(...row.map(b => b.y + b.h));
    const span = last.x + last.w - first.x;
    if (span < row.length * first.h * 0.36) continue;
    const pad = Math.max(2, Math.round(first.h * 0.13));
    const x = Math.max(0, first.x - pad) * step, y = Math.max(0, top - pad) * step;
    // Estimate the baseline from character centers, rejecting curved or
    // staggered groups that just happen to have similar character sizes.
    const center = (b: Box) => b.y + b.h / 2;
    const slope = (center(last) - center(first)) / (last.x - first.x + (last.w - first.w) / 2);
    if (Math.abs(slope) > 0.4 || row.some(b =>
      Math.abs(center(b) - center(first) - slope * (b.x - first.x + (b.w - first.w) / 2)) > first.h * 0.22)) continue;
    const delta = slope * (span + 2 * pad);
    const rise = Math.abs(delta) < first.h * 0.2 ? 0 : Math.round(delta * step);
    if (Math.abs(rise) > (bottom - top - first.h * 0.55) * step) continue;
    boxes.push({ x, y, count: row.length, rise, w: Math.min(width, (last.x + last.w + pad) * step) - x,
      h: Math.min(height, (bottom + pad) * step) - y });
  }
  const size = (b: Line) => b.h - Math.abs(b.rise);
  boxes.sort((a,b) => size(b) - size(a));
  return boxes.filter(b => size(b) > size(boxes[0]) / 2).slice(0, 4);
}

export function identifierLines(gray: Uint8Array, width: number, height: number) {
  const rows = detect(gray, width, height, 24);
  // Small captions may survive even when a blurred or faint ID does not.
  if (rows.some(row => row.count > 6)) return rows;
  const faint = detect(gray, width, height, 14);
  return !rows.length || faint.some(row => row.h > rows[0].h) ? faint : rows;
}

// Isolate the text from its captions and surrounding background. Mixing
// the original gray plate into a white page skews OCR's contrast threshold.
export function identifierPage(gray: Uint8Array, width: number, height: number, singleLine: boolean, pitch = 38) {
  let rows = identifierLines(gray, width, height);
  let sideways = false;
  // With no horizontal runs, try a quarter turn. Both landscape directions
  // fit on one small OCR page, so there's no second camera upload.
  if (!rows.length && !singleLine && width >= 40 && height >= 40) {
    const rotated = new Uint8Array(gray.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) rotated[(width - x - 1) * height + y] = gray[y * width + x];
    rows = identifierLines(rotated, height, width);
    gray = rotated;
    width = height;
    sideways = true;
  }
  if (!rows.length || (singleLine && rows.length !== 1)) return null;
  // Limit the stretch on unusually narrow or wide lettering.
  const lines = rows.map(row => {
    const ratio = row.w / (row.h - Math.abs(row.rise));
    const targetWidth = Math.round(Math.min(1.6 * 52 * ratio, Math.max(0.7 * 52 * ratio, pitch * row.count)));
    return { ...row, targetWidth };
  });
  const pageWidth = Math.max(...lines.map(l => l.targetWidth)) + 40;
  const pageHeight = lines.length * 80 * (sideways ? 2 : 1);
  const pixels = new Uint8Array(pageWidth * pageHeight).fill(255);
  for (const [index, line] of lines.entries()) {
    const { data, height: h } = straighten(gray, width, line);
    const w = line.w;
    // Normalize each row separately so glare or shadows elsewhere cannot hide it.
    const histogram = new Uint32Array(256);
    for (const v of data) histogram[v]++;
    function percentile(target: number) {
      let total = 0;
      for (let v = 0; v < histogram.length; v++) {
        total += histogram[v];
        if (total >= data.length * target) return v;
      }
      return 255;
    }
    const low = percentile(0.04), gain = 255 / Math.max(1, percentile(0.85) - low);
    // Use the same bilinear sampling in the browser and on the server.
    for (let y = 0; y < 52; y++) {
      const sy = Math.max(0, Math.min(h - 1, (y + 0.5) * h / 52 - 0.5));
      const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
      for (let x = 0; x < line.targetWidth; x++) {
        const sx = Math.max(0, Math.min(w - 1, (x + 0.5) * w / line.targetWidth - 0.5));
        const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
        const a = data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx;
        const b = data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx;
        const value = Math.max(0, Math.min(255, Math.round((a * (1 - fy) + b * fy - low) * gain)));
        pixels[(index * 80 + 14 + y) * pageWidth + 20 + x] = value;
        if (sideways) pixels[((index + lines.length) * 80 + 65 - y) * pageWidth + 19 + line.targetWidth - x] = value;
      }
    }
  }
  return { pixels, width: pageWidth, height: pageHeight, lines, sideways };
}

// Slide each column by the measured baseline slope. Only deskew a row
// when the end characters differ in height by at least a fifth of a letter.
export function straighten(gray: Uint8Array, width: number, line: Omit<Line, "count">) {
  const { x, y, w, h, rise } = line;
  const height = h - Math.abs(rise);
  const data = new Uint8Array(w * height);
  for (let col = 0; col < w; col++) {
    const shift = Math.max(0, -rise) + rise * col / w;
    const fraction = shift % 1;
    const start = (y + Math.floor(shift)) * width + x + col;
    for (let row = 0; row < height; row++) {
      const i = start + row * width;
      data[row * w + col] = fraction ? Math.round(gray[i] * (1 - fraction) + gray[i + width] * fraction) : gray[i];
    }
  }
  return { data, height };
}
