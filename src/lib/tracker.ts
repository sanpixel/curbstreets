// Curbstreets: keeps one identity per vehicle while it is in view.
//
// Each frame the detector gives boxes; this matches them to the vehicles already being followed by
// overlap (IoU), allowing for each one's recent movement, so a tag stays on the same car as it slides
// across the screen. A vehicle that goes unseen for a moment is kept a little while before it is dropped.

export type Box = { x: number; y: number; w: number; h: number };
export type Detection = Box & { label: string; score: number };
export type Track = {
  id: number;
  box: Box;
  vx: number; // box centre velocity, px per ms
  vy: number;
  label: string;
  score: number;
  born: number;
  seen: number;
  hits: number;
};

const iou = (a: Box, b: Box) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
};

export class Tracker {
  tracks: Track[] = [];
  private next = 1;
  constructor(private keepMs = 700, private minIou = 0.2) {}

  update(dets: Detection[], now: number): Track[] {
    // Where each track should be now, from its last speed.
    const predicted = this.tracks.map((t) => {
      const dt = now - t.seen;
      return { ...t.box, x: t.box.x + t.vx * dt, y: t.box.y + t.vy * dt };
    });
    // Greedy match, best overlaps first.
    const pairs: [number, number, number][] = [];
    dets.forEach((d, di) => predicted.forEach((p, ti) => {
      const v = iou(d, p);
      if (v >= this.minIou) pairs.push([v, di, ti]);
    }));
    pairs.sort((a, b) => b[0] - a[0]);
    const usedD = new Set<number>(), usedT = new Set<number>();
    for (const [, di, ti] of pairs) {
      if (usedD.has(di) || usedT.has(ti)) continue;
      usedD.add(di); usedT.add(ti);
      const t = this.tracks[ti], d = dets[di], dt = Math.max(1, now - t.seen);
      const cx = d.x + d.w / 2, cy = d.y + d.h / 2, ox = t.box.x + t.box.w / 2, oy = t.box.y + t.box.h / 2;
      t.vx = 0.6 * t.vx + 0.4 * ((cx - ox) / dt);
      t.vy = 0.6 * t.vy + 0.4 * ((cy - oy) / dt);
      // Smooth the box a little so tags don't jitter.
      t.box = { x: 0.4 * t.box.x + 0.6 * d.x, y: 0.4 * t.box.y + 0.6 * d.y, w: 0.4 * t.box.w + 0.6 * d.w, h: 0.4 * t.box.h + 0.6 * d.h };
      t.label = d.label; t.score = d.score; t.seen = now; t.hits++;
    }
    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      this.tracks.push({ id: this.next++, box: { x: d.x, y: d.y, w: d.w, h: d.h }, vx: 0, vy: 0, label: d.label, score: d.score, born: now, seen: now, hits: 1 });
    });
    this.tracks = this.tracks.filter((t) => now - t.seen <= this.keepMs);
    return this.tracks;
  }
}
