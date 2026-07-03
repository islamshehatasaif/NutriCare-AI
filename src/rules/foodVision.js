/**
 * Camera food scanner — Claude vision estimate.
 *
 * Sends a food photo to Claude and asks for a structured estimate of the
 * food(s), the visible portion in grams, and kcal/100g.
 *
 * HUMAN-IN-THE-LOOP: this only PROPOSES. Nothing is logged here — the patient
 * reviews and adjusts grams in the UI, then saves via the normal /food route.
 * Portion size from a single flat photo is inherently approximate, so the
 * result carries a per-item confidence and a caveat that the UI surfaces.
 *
 * Falls back gracefully with no API key ({ available:false }) or on any error
 * ({ available:true, foods:[] }) — the demo never breaks.
 */

const SYSTEM_PROMPT = `You are a clinical-nutrition vision assistant. Given a photo of food, identify each distinct food item and estimate its portion. Be honest about uncertainty — estimating portion size from a single 2D photo is approximate.

Return ONLY strict JSON (no markdown, no prose) in exactly this shape:
{"foods":[{"name":"grilled chicken breast","grams":150,"kcalPer100g":165,"confidence":"high"}],"note":"portion is estimated from the photo"}

Rules:
- kcalPer100g = calories per 100 g of that food as commonly prepared.
- grams = your best estimate of the portion actually visible on the plate.
- confidence is one of: "high", "medium", "low".
- Prefer 1-4 items; merge trivial garnishes.
- If no food is recognizable, return {"foods":[],"note":"no food detected"}.`;

const IMG_RE = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s;

// Real Anthropic keys start with sk-ant-. Placeholders/typos → treat as absent
// so the UI shows the honest "scanning is off" message instead of a failed call.
function validKey() {
  const k = process.env.ANTHROPIC_API_KEY;
  return k && k.startsWith('sk-ant-') ? k : null;
}

async function scanFood(dataUrl) {
  if (!validKey()) return { available: false, reason: 'no-api-key', foods: [] };
  const m = IMG_RE.exec(dataUrl || '');
  if (!m) return { available: true, foods: [], note: 'unsupported image' };
  const [, mediaType, b64] = m;
  try {
    const body = {
      model: process.env.NUTRICARE_LLM_MODEL || 'claude-opus-4-8',
      max_tokens: 700,
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: b64 } },
          { type: 'text', text: 'Identify the food(s) and estimate grams and kcal/100g. Return only the JSON.' },
        ],
      }],
    };
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': validKey(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    });
    if (!resp.ok) return { available: true, foods: [], note: 'scan failed' };
    const data = await resp.json();
    const text = (data.content || []).map(c => c.text).join('').trim();
    const parsed = parseJson(text);
    if (!parsed) return { available: true, foods: [], note: 'could not read result' };
    const foods = (parsed.foods || []).filter(f => f && f.name).slice(0, 6).map(f => ({
      name: String(f.name).slice(0, 80),
      grams: clampNum(f.grams, 1, 3000, 100),
      kcalPer100g: clampNum(f.kcalPer100g, 0, 900, 100),
      confidence: ['high', 'medium', 'low'].includes(f.confidence) ? f.confidence : 'low',
    }));
    return { available: true, foods, note: String(parsed.note || '').slice(0, 200), generatedBy: 'llm-vision' };
  } catch {
    return { available: true, foods: [], note: 'scan error' }; // graceful — demo never breaks
  }
}

// Tolerant JSON: try whole string, else grab the first {...} block.
function parseJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* give up */ } }
  return null;
}

function clampNum(v, min, max, dflt) {
  const n = Number(v);
  if (!isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.round(n)));
}

module.exports = { scanFood };
