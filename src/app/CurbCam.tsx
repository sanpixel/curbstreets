"use client";
// Curbstreets: the camera screen.
//
// 1. The phone finds every vehicle in each frame (MediaPipe object detector, on device) and follows it
//    (src/lib/tracker.ts), so a tag appears with the car and stays on it.
// 2. For each vehicle it keeps the sharpest, largest crop from its first half-second and sends only that one
//    picture to /api/identify (Gemini Flash): make, model, year range, value range. One call per vehicle.
// 3. Tags are drawn straight onto the page each frame (no React re-render), with a line to the car.
// 4. A running tally (cars, total value, priciest) and a log of each drive stay on the phone. The log also keeps
//    what the AI looks cost: each car's, each drive's (cars plus the looks that turned out not to be one), all drives'.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ObjectDetector } from "@mediapipe/tasks-vision";
import { Tracker, type Detection, type Track } from "@/lib/tracker";
import type { Identity } from "@/lib/identify";

type Car = {
  id: number;
  status: "looking" | "asking" | "done" | "error" | "skip";
  best: { score: number; jpeg: string } | null;
  ident: Identity | null;
  label: string;
  at: number;
  error?: string;
  el?: HTMLDivElement;
  line?: SVGLineElement;
  dot?: SVGCircleElement;
};
type Drive = {
  started: number;
  cars: { make: string; model: string; year: string; low: number | null; high: number | null; at: number; ai?: number | null }[];
  ai?: number;    // US dollars spent on AI looks this drive (drives logged before Dec 18, 2026 have none)
  looks?: number; // AI looks with a known cost, cars or not
};

const VEHICLES = ["car", "truck", "bus", "motorcycle"];
const GOLD = 80_000;
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

export const money = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M` : n >= 10_000 ? `$${Math.round(n / 1000)}k` : n >= 1000 ? `$${(n / 1000).toFixed(1)}k` : `$${n}`);
const range = (lo: number | null, hi: number | null) => (lo && hi ? (lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`) : lo || hi ? money((lo || hi)!) : "");
const mid = (i: Identity | null) => (i && i.value_low && i.value_high ? (i.value_low + i.value_high) / 2 : i?.value_low || i?.value_high || 0);
const yearText = (i: Identity) => (i.year_likely ? String(i.year_likely) : i.year_from && i.year_to ? `${i.year_from}–${String(i.year_to).slice(2)}` : i.year_from ? String(i.year_from) : "");
// AI spend: dollars from $0.01 up, cents below that (one look is usually under a cent).
const cents = (n: number) => `${(n * 100).toFixed(n >= 0.1 ? 0 : n >= 0.01 ? 1 : 2)}¢`;
const usd = (n: number) => (n >= 0.01 ? `$${n.toFixed(2)}` : cents(n));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// How sharp a crop is: variance of a Laplacian on a small grey copy. Blurry frames score low.
function sharpness(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const d = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    s += l; s2 += l * l; n++;
  }
  return n ? s2 / n - (s / n) ** 2 : 0;
}

export default function CurbCam() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const detector = useRef<ObjectDetector | null>(null);
  const tracker = useRef(new Tracker());
  const cars = useRef(new Map<number, Car>());
  const inflight = useRef(0);
  const raf = useRef(0);
  const drive = useRef<Drive | null>(null);
  const settings = useRef({ tick: false });

  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("Point it at the road and tap Start.");
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [tally, setTally] = useState({ n: 0, total: 0, top: "" });
  const [sheet, setSheet] = useState<Car | null>(null);
  const [panel, setPanel] = useState<"" | "log" | "settings">("");
  const [tick, setTick] = useState(false);
  const [drives, setDrives] = useState<Drive[]>([]);
  const [canInstall, setCanInstall] = useState(false);
  const [android, setAndroid] = useState(false);
  const bip = useRef<(Event & { prompt: () => Promise<void> }) | null>(null);

  useEffect(() => {
    fetch("/api/identify").then((r) => r.json()).then((j) => setAiReady(!!j.ready)).catch(() => setAiReady(false));
    settings.current.tick = store.get("curb.tick", false); setTick(settings.current.tick);
    setDrives(store.get<Drive[]>("curb.drives", []));
    if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
    // Install: offered in a browser, not inside the installed app or the phone apps (Capacitor).
    const installed = matchMedia("(display-mode: standalone)").matches || matchMedia("(display-mode: fullscreen)").matches || (navigator as Navigator & { standalone?: boolean }).standalone || "Capacitor" in window;
    setCanInstall(!installed);
    setAndroid(!installed && /Android/i.test(navigator.userAgent));
    const onBip = (e: Event) => { e.preventDefault(); bip.current = e as Event & { prompt: () => Promise<void> }; };
    addEventListener("beforeinstallprompt", onBip);
    return () => removeEventListener("beforeinstallprompt", onBip);
  }, []);

  const install = async () => {
    if (bip.current) { await bip.current.prompt(); bip.current = null; return; }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setStatus(ios ? "In Safari: tap Share (under ⋯ on iOS 26 and later), then Add to Home Screen." : "In Chrome: tap ⋮, then Add to Home screen (or Install app).");
  };

  const recount = useCallback(() => {
    const done = [...cars.current.values()].filter((c) => c.ident?.vehicle);
    const total = done.reduce((a, c) => a + mid(c.ident), 0);
    const top = done.reduce<Car | null>((a, c) => (!a || mid(c.ident) > mid(a.ident) ? c : a), null);
    setTally({ n: done.length, total, top: top?.ident ? `${top.ident.make} ${top.ident.model} ${money(Math.round(mid(top.ident)))}` : "" });
  }, []);

  const beep = () => {
    try {
      const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
      o.frequency.value = 1400; g.gain.setValueAtTime(0.06, a.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.08);
      o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.09);
      navigator.vibrate?.(12);
    } catch {}
  };

  // Send one vehicle's best crop to be named and valued.
  const ask = useCallback(async (car: Car) => {
    if (!car.best) return;
    car.status = "asking"; inflight.current++;
    try {
      const r = await fetch("/api/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: car.best.jpeg }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Couldn't name it.");
      car.ident = j as Identity;
      car.status = car.ident.vehicle && car.ident.make ? "done" : "skip";
      const spent = typeof car.ident.ai?.usd === "number" ? car.ident.ai.usd : null;
      const d = drive.current;
      if (d) {
        // Every look costs, a car or not, so the drive's AI total counts them all.
        if (spent !== null) { d.ai = (d.ai ?? 0) + spent; d.looks = (d.looks ?? 0) + 1; }
        if (car.status === "done") {
          const i = car.ident;
          d.cars.push({ make: i.make, model: i.model, year: yearText(i), low: i.value_low, high: i.value_high, at: Date.now(), ai: spent });
          if (settings.current.tick && (i.value_high ?? 0) >= 100_000) beep();
        }
        if (spent !== null || car.status === "done") { const all = store.get<Drive[]>("curb.drives", []); all[0] = d; store.set("curb.drives", all); }
      }
      recount();
    } catch (e) {
      car.status = "error"; car.error = (e as Error).message;
    } finally { inflight.current--; }
  }, [recount]);

  // The cover transform: video pixels -> screen pixels (the video fills the screen and is cropped).
  const toScreen = () => {
    const v = videoRef.current!, W = v.clientWidth, H = v.clientHeight, vw = v.videoWidth || 1, vh = v.videoHeight || 1;
    const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    return { s, ox, oy, W, H };
  };

  const crop = useRef<HTMLCanvasElement | null>(null);
  const tiny = useRef<HTMLCanvasElement | null>(null);
  // Keep the best picture of each new vehicle over its first half-second.
  const consider = (car: Car, t: Track) => {
    const v = videoRef.current!;
    const pad = 0.06, x = Math.max(0, t.box.x - t.box.w * pad), y = Math.max(0, t.box.y - t.box.h * pad);
    const w = Math.min(v.videoWidth - x, t.box.w * (1 + 2 * pad)), h = Math.min(v.videoHeight - y, t.box.h * (1 + 2 * pad));
    if (w < 40 || h < 30) return;
    const tc = tiny.current ?? (tiny.current = document.createElement("canvas")); tc.width = 64; tc.height = 48;
    const tctx = tc.getContext("2d", { willReadFrequently: true })!; tctx.drawImage(v, x, y, w, h, 0, 0, 64, 48);
    const score = Math.sqrt(w * h) * Math.log(1 + sharpness(tctx, 64, 48)) * (t.box.x > 2 && t.box.x + t.box.w < v.videoWidth - 2 ? 1 : 0.6);
    if (car.best && score <= car.best.score) return;
    const scale = Math.min(1, 448 / Math.max(w, h)), c = crop.current ?? (crop.current = document.createElement("canvas"));
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext("2d")!.drawImage(v, x, y, w, h, 0, 0, c.width, c.height);
    car.best = { score, jpeg: c.toDataURL("image/jpeg", 0.85).split(",")[1] };
  };

  const draw = (tracks: Track[], now: number) => {
    const layer = layerRef.current!, svg = svgRef.current!, { s, ox, oy, W } = toScreen();
    const live = new Set(tracks.map((t) => t.id));
    for (const [id, car] of cars.current) {
      if (live.has(id)) continue;
      car.el?.remove(); car.line?.remove(); car.dot?.remove(); car.el = undefined; car.line = undefined; car.dot = undefined;
      if (now - car.at > 120_000) cars.current.delete(id);
    }
    for (const t of tracks) {
      let car = cars.current.get(t.id);
      if (!car) { car = { id: t.id, status: "looking", best: null, ident: null, label: t.label, at: now }; cars.current.set(t.id, car); }
      if (car.status === "looking") {
        consider(car, t);
        const age = now - t.born;
        if (aiReady && car.best && t.hits >= 3 && (age > 450 || t.box.w * s > W * 0.45) && inflight.current < 4) ask(car);
      }
      if (!car.el) {
        car.el = document.createElement("div"); car.el.className = "tag"; car.el.dataset.id = String(t.id); layer.appendChild(car.el);
        car.line = document.createElementNS("http://www.w3.org/2000/svg", "line"); car.line.setAttribute("class", "lead"); svg.appendChild(car.line);
        car.dot = document.createElementNS("http://www.w3.org/2000/svg", "circle"); car.dot.setAttribute("r", "4"); car.dot.setAttribute("class", "dot"); svg.appendChild(car.dot);
      }
      const i = car.ident, gold = (i?.value_high ?? 0) >= GOLD;
      const html = i && car.status === "done"
        ? `<span class="yr">≈${esc(yearText(i))}</span><b class="mm">${esc(i.make)} ${esc(i.model)}</b><span class="px">${esc(range(i.value_low, i.value_high))}<small>est.</small></span>`
        : car.status === "skip" ? "" : `<span class="yr">${car.status === "error" ? "!" : "…"}</span><b class="mm">${esc(car.label)}</b><span class="px dim">${aiReady === false ? "AI off" : car.status === "error" ? "missed" : "looking"}</span>`;
      if (car.el.dataset.h !== html) { car.el.innerHTML = html; car.el.dataset.h = html; }
      car.el.classList.toggle("gold", gold);
      car.el.style.display = html ? "" : "none";
      car.el.style.opacity = String(i && car.status === "done" ? 0.55 + 0.45 * i.confidence : 0.75);
      // Anchor: the top centre of the vehicle. The tag sits above it, kept on screen.
      const ax = ox + (t.box.x + t.box.w / 2) * s, ay = oy + t.box.y * s;
      const tw = car.el.offsetWidth || 150, th = car.el.offsetHeight || 54;
      const tx = Math.max(6, Math.min(W - tw - 6, ax - tw / 2)), ty = Math.max(54, ay - th - 34);
      car.el.style.transform = `translate(${tx}px, ${ty}px)`;
      car.line!.setAttribute("x1", String(ax)); car.line!.setAttribute("y1", String(ay + 10));
      car.line!.setAttribute("x2", String(tx + tw / 2)); car.line!.setAttribute("y2", String(ty + th));
      car.dot!.setAttribute("cx", String(ax)); car.dot!.setAttribute("cy", String(ay + 10));
      car.line!.style.display = car.dot!.style.display = html ? "" : "none";
    }
  };

  const loop = useCallback(() => {
    const v = videoRef.current, d = detector.current;
    if (v && d && v.readyState >= 2) {
      const now = performance.now();
      const res = d.detectForVideo(v, now);
      const dets: Detection[] = res.detections.flatMap((x) => {
        const c = x.categories?.[0], b = x.boundingBox;
        return c && b && VEHICLES.includes(c.categoryName) ? [{ x: b.originX, y: b.originY, w: b.width, h: b.height, label: c.categoryName, score: c.score }] : [];
      });
      draw(tracker.current.update(dets, now), now);
    }
    raf.current = requestAnimationFrame(loop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiReady]);

  const start = async () => {
    try {
      setStatus("Starting the camera…");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      const v = videoRef.current!; v.srcObject = stream; await v.play();
      if (!detector.current) {
        setStatus("Loading the car finder…");
        const { FilesetResolver, ObjectDetector } = await import("@mediapipe/tasks-vision");
        const files = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
        const opts = (delegate: "GPU" | "CPU") => ({ baseOptions: { modelAssetPath: "/models/efficientdet_lite0.tflite", delegate }, runningMode: "VIDEO" as const, scoreThreshold: 0.35, maxResults: 12, categoryAllowlist: VEHICLES });
        detector.current = await ObjectDetector.createFromOptions(files, opts("GPU")).catch(() => ObjectDetector.createFromOptions(files, opts("CPU")));
      }
      drive.current = { started: Date.now(), cars: [] };
      const all = store.get<Drive[]>("curb.drives", []); all.unshift(drive.current); store.set("curb.drives", all.slice(0, 50));
      setRunning(true); setStatus("");
      cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(loop);
    } catch (e) {
      setStatus(`Couldn't start: ${(e as Error).message}`);
    }
  };

  const stop = () => {
    cancelAnimationFrame(raf.current);
    const v = videoRef.current; (v?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop()); if (v) v.srcObject = null;
    for (const c of cars.current.values()) { c.el?.remove(); c.line?.remove(); c.dot?.remove(); c.el = undefined; c.line = undefined; c.dot = undefined; }
    tracker.current = new Tracker();
    setRunning(false); setDrives(store.get<Drive[]>("curb.drives", [])); setStatus("Stopped. Your drive is in the log.");
  };

  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  useEffect(() => { if (running) { cancelAnimationFrame(raf.current); raf.current = requestAnimationFrame(loop); } }, [loop, running]);

  const onLayerClick = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest(".tag") as HTMLElement | null;
    if (!el) return;
    const car = cars.current.get(Number(el.dataset.id));
    if (car) setSheet({ ...car });
  };

  const share = async (text: string) => {
    const url = "https://curbstreets.clocknumbers.com";
    try { if (navigator.share) { await navigator.share({ title: "Curbstreets", text, url }); return; } } catch { return; }
    try { await navigator.clipboard.writeText(`${text} ${url}`); setStatus("Copied to share."); } catch {}
  };
  const driveTotal = (d: Drive) => d.cars.reduce((a, c) => a + (c.low && c.high ? (c.low + c.high) / 2 : c.low || c.high || 0), 0);

  return (
    <main className="cam">
      <video ref={videoRef} playsInline muted autoPlay />
      <svg ref={svgRef} className="leads" />
      <div ref={layerRef} className="tags" onClick={onLayerClick} />

      <header className="top">
        <div className="brand">CURB<span>STREETS</span></div>
        <div className="tally">
          <div><b>{tally.n}</b><small>{tally.n === 1 ? "car" : "cars"}</small></div>
          <div><b>{money(Math.round(tally.total))}</b><small>passed you</small></div>
          {tally.top && <div className="topcar"><b>{tally.top}</b><small>priciest</small></div>}
        </div>
      </header>

      {status && <p className="status">{status}</p>}
      {android && !running && <a className="apk" href="/download/curbstreets.apk" download>Get the Android app</a>}
      {aiReady === false && <p className="status warn">Naming cars is off: the AI key isn&apos;t set on the server yet. Tags still find vehicles.</p>}

      <nav className="bar">
        {running ? <button className="go stop" onClick={stop}>Stop</button> : <button className="go" onClick={start}>Start</button>}
        <button onClick={() => { setDrives(store.get<Drive[]>("curb.drives", [])); setPanel(panel === "log" ? "" : "log"); }}>Log</button>
        <button onClick={() => setPanel(panel === "settings" ? "" : "settings")}>Settings</button>
        {canInstall && !running && <button onClick={install}>Install</button>}
        <button onClick={() => share(tally.n ? `${money(Math.round(tally.total))} of cars just passed me (${tally.n} cars).` : "Point your phone at traffic: every car gets its price.")}>Share</button>
      </nav>

      {panel === "settings" && (
        <section className="panel">
          <h2>Settings</h2>
          <label className="row"><input type="checkbox" checked={tick} onChange={(e) => { settings.current.tick = e.target.checked; setTick(e.target.checked); store.set("curb.tick", e.target.checked); }} /> Soft tick when a car over $100k passes</label>
          <p className="fine">Values are estimates for private-party sale at typical mileage, not quotes. Only one cropped photo per vehicle leaves the phone, to be named; it isn&apos;t kept.</p>
          <button onClick={() => setPanel("")}>Close</button>
        </section>
      )}

      {panel === "log" && (
        <section className="panel">
          <h2>Drives</h2>
          {(() => {
            const paid = drives.filter((d) => typeof d.ai === "number");
            if (!paid.length) return null;
            const spent = paid.reduce((a, d) => a + (d.ai ?? 0), 0), looks = paid.reduce((a, d) => a + (d.looks ?? 0), 0);
            return <p className="fine">AI cost so far: {usd(spent)} for {looks} {looks === 1 ? "look" : "looks"}{looks ? `, about ${cents(spent / looks)} each` : ""}.</p>;
          })()}
          {drives.length ? drives.map((d) => (
            <details key={d.started}>
              <summary>{new Date(d.started).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {d.cars.length} cars · {money(Math.round(driveTotal(d)))}{typeof d.ai === "number" && <small className="ai"> · AI {usd(d.ai)}</small>}</summary>
              <ul>{d.cars.map((c, i) => <li key={i}>{c.year} {c.make} {c.model} <span>{range(c.low, c.high)}{typeof c.ai === "number" && <small className="ai">AI {cents(c.ai)}</small>}</span></li>)}</ul>
              {typeof d.ai === "number" && (d.looks ?? 0) > d.cars.length && <p className="fine">AI {usd(d.ai)} for {d.looks} looks: {d.cars.length} cars, {(d.looks ?? 0) - d.cars.length} that weren't.</p>}
              <button onClick={() => share(`${money(Math.round(driveTotal(d)))} of cars passed me (${d.cars.length} cars).`)}>Share this drive</button>
            </details>
          )) : <p className="fine">No drives yet. Tap Start.</p>}
          <button onClick={() => setPanel("")}>Close</button>
        </section>
      )}

      {sheet && (
        <section className="panel sheet" onClick={() => setSheet(null)}>
          {sheet.best && <img alt="" src={`data:image/jpeg;base64,${sheet.best.jpeg}`} />}
          {sheet.ident?.vehicle ? (
            <>
              <h2>{sheet.ident.make} {sheet.ident.model}{sheet.ident.trim ? ` ${sheet.ident.trim}` : ""}</h2>
              <p className="big">{range(sheet.ident.value_low, sheet.ident.value_high)} <small>est. private-party</small></p>
              <p>Model years {sheet.ident.year_from ?? "?"}–{sheet.ident.year_to ?? "?"}, most likely <b>{sheet.ident.year_likely ?? "?"}</b> · {sheet.ident.body}</p>
              <p className="fine">{sheet.ident.note} · {Math.round(sheet.ident.confidence * 100)}% sure</p>
            </>
          ) : <h2>{sheet.status === "error" ? `Missed: ${sheet.error ?? ""}` : "Still looking…"}</h2>}
          <button>Close</button>
        </section>
      )}
    </main>
  );
}
