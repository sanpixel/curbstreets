// Curbstreets: names one vehicle from one photo, with a value estimate. Server only.
//
// Claude, one of three ways, first that's set: ANTHROPIC_API_KEY here (Anthropic SDK, structured outputs);
// or through baseline, which already holds a Claude key (CURB_SHARED_SECRET, shared with baseline); or
// Gemini Flash (GEMINI_API_KEY). Either way the app gets the same Identity object.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export type Identity = {
  vehicle: boolean;
  make: string;
  model: string;
  trim: string | null;
  body: string;
  year_from: number | null;
  year_to: number | null;
  year_likely: number | null;
  confidence: number; // 0 to 1
  value_low: number | null; // US dollars, private-party, typical mileage, average condition
  value_high: number | null;
  note: string;
  ai?: AiCost; // what this one look cost (tokens and US dollars), kept in the drive log
};
export type AiCost = { model: string; input_tokens: number; output_tokens: number; usd: number | null };

// US dollars per million tokens, [input, output], Claude API list prices (Nov 2026). Thinking bills as output.
// First match wins, so longer ids come before their prefixes.
const PRICE: [string, number, number][] = [
  ["claude-opus-5-5", 4, 20], ["claude-opus-5", 5, 25], ["claude-opus-4-8", 5, 25], ["claude-opus-4-7", 5, 25], ["claude-opus-4-6", 5, 25],
  ["claude-fable-5-2", 8, 40], ["claude-mythos-5-2", 8, 40], ["claude-fable-5", 10, 50], ["claude-mythos-5", 10, 50],
  ["claude-sonnet-5", 2, 10], ["claude-sonnet-4-6", 3, 15], ["claude-haiku-5-5", 0.1, 0.5], ["claude-haiku-4-5", 1, 5],
];
type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
function claudeCost(model: string, u: Usage): AiCost {
  const p = PRICE.find(([id]) => model.startsWith(id));
  const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const usd = p ? (u.input_tokens + 1.25 * (u.cache_creation_input_tokens ?? 0) + 0.1 * (u.cache_read_input_tokens ?? 0)) * p[1] / 1e6 + u.output_tokens * p[2] / 1e6 : null;
  return { model, input_tokens: input, output_tokens: u.output_tokens, usd: usd === null ? null : Math.round(usd * 1e6) / 1e6 };
}
// A cost that came over the wire (from baseline), checked field by field.
function wireCost(v: unknown): AiCost | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>, n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
  return { model: String(o.model ?? "").slice(0, 60), input_tokens: n(o.input_tokens) ?? 0, output_tokens: n(o.output_tokens) ?? 0, usd: n(o.usd) };
}

const PROMPT = `You are looking at one photo of a single road vehicle cropped from a phone camera, often from a moving car, sometimes blurred or partly hidden.
Identify it. Answer only with JSON matching the schema.
- vehicle: false if this is not a road vehicle (then leave the rest empty or null).
- make and model as commonly written (e.g. "Toyota", "Camry"). Use "" if you truly cannot tell.
- trim only when you are confident from visible badges or features, else null.
- body: one of sedan, suv, pickup, van, coupe, hatchback, wagon, convertible, motorcycle, bus, truck, other.
- year_from / year_to: the model-year range of the generation you see; year_likely: the single most likely model year.
- confidence: 0 to 1 for make+model being right.
- value_low / value_high: today's US private-party value range in whole dollars for that year range at typical mileage for its age and average condition. Null if unknown.
- note: at most 8 words on what gave it away (e.g. "split grille, L-shaped tail lights").`;

const SCHEMA = {
  type: "OBJECT",
  properties: {
    vehicle: { type: "BOOLEAN" },
    make: { type: "STRING" },
    model: { type: "STRING" },
    trim: { type: "STRING", nullable: true },
    body: { type: "STRING" },
    year_from: { type: "INTEGER", nullable: true },
    year_to: { type: "INTEGER", nullable: true },
    year_likely: { type: "INTEGER", nullable: true },
    confidence: { type: "NUMBER" },
    value_low: { type: "INTEGER", nullable: true },
    value_high: { type: "INTEGER", nullable: true },
    note: { type: "STRING" },
  },
  required: ["vehicle", "make", "model", "body", "confidence", "note"],
};

const has = (k: string) => { const v = (process.env[k] ?? "").trim(); return !!v && v !== "FILL_ME"; };
export function aiReady() {
  return has("ANTHROPIC_API_KEY") || has("CURB_SHARED_SECRET") || has("GEMINI_API_KEY");
}

export async function identify(jpegBase64: string): Promise<Identity> {
  if (has("ANTHROPIC_API_KEY")) return identifyClaude(jpegBase64);
  if (has("CURB_SHARED_SECRET")) return identifyViaBaseline(jpegBase64);
  return identifyGemini(jpegBase64);
}

// Through baseline (sanpixel/baseline /api/curbstreets/identify), which holds the Claude key already in use there.
async function identifyViaBaseline(jpegBase64: string): Promise<Identity> {
  const base = (process.env.CURB_BASELINE_URL ?? "https://baseline.clocknumbers.com").trim();
  const r = await fetch(`${base}/api/curbstreets/identify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-curb-key": (process.env.CURB_SHARED_SECRET ?? "").trim() },
    body: JSON.stringify({ image: jpegBase64 }),
    signal: AbortSignal.timeout(20_000),
  });
  const j = (await r.json().catch(() => ({}))) as Partial<Identity> & { error?: string };
  if (!r.ok) throw new Error(j.error || `baseline ${r.status}`);
  return { ...tidy(j), ai: wireCost(j.ai) };
}

const ClaudeIdentity = z.object({
  vehicle: z.boolean(),
  make: z.string(),
  model: z.string(),
  trim: z.string().nullable(),
  body: z.string(),
  year_from: z.number().int().nullable(),
  year_to: z.number().int().nullable(),
  year_likely: z.number().int().nullable(),
  confidence: z.number(),
  value_low: z.number().int().nullable(),
  value_high: z.number().int().nullable(),
  note: z.string(),
});

let anthropic: Anthropic | null = null;
async function identifyClaude(jpegBase64: string): Promise<Identity> {
  anthropic ??= new Anthropic({ timeout: 15_000, maxRetries: 1 });
  // Low effort: one quick look per car. Server-side fallbacks re-run the request on another model if this one declines.
  const response = await anthropic.beta.messages.parse({
    model: (process.env.CLAUDE_MODEL ?? "claude-opus-5-5").trim(),
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(ClaudeIdentity) },
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpegBase64 } },
        { type: "text", text: PROMPT },
      ],
    }],
  });
  if (response.stop_reason === "refusal") throw new Error("The model declined this picture.");
  const o = response.parsed_output;
  if (!o) throw new Error("No answer came back.");
  return { ...tidy(o), ai: claudeCost(response.model, response.usage) };
}

function tidy(o: Partial<Identity>): Identity {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  return {
    vehicle: !!o.vehicle,
    make: String(o.make ?? "").slice(0, 40),
    model: String(o.model ?? "").slice(0, 60),
    trim: o.trim ? String(o.trim).slice(0, 40) : null,
    body: String(o.body ?? "other").slice(0, 20),
    year_from: num(o.year_from),
    year_to: num(o.year_to),
    year_likely: num(o.year_likely),
    confidence: Math.max(0, Math.min(1, Number(o.confidence) || 0)),
    value_low: num(o.value_low),
    value_high: num(o.value_high),
    note: String(o.note ?? "").slice(0, 80),
  };
}

async function identifyGemini(jpegBase64: string): Promise<Identity> {
  const key = (process.env.GEMINI_API_KEY ?? "").trim();
  const model = (process.env.GEMINI_MODEL ?? "gemini-flash-latest").trim();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: "image/jpeg", data: jpegBase64 } }, { text: PROMPT }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json", responseSchema: SCHEMA, maxOutputTokens: 400 },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = (await r.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  };
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
  const u = j.usageMetadata ?? {};
  // Tokens only: no Gemini price is kept here, so the log shows no dollar figure for these looks.
  const ai: AiCost = { model, input_tokens: u.promptTokenCount ?? 0, output_tokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), usd: null };
  return { ...tidy(JSON.parse(text) as Partial<Identity>), ai };
}

