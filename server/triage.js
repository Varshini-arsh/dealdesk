// Triage engine: classify an inbound email, extract fields, score against the fund thesis.
// Deterministic rules always run; Gemini is used when GEMINI_API_KEY is set, with rules as fallback.

export const THESIS = {
  stages: { 'Pre-seed': 10, 'Seed': 25, 'Series A': 20, 'Series B': 5 },
  sectors: {
    'Fintech': 20, 'SaaS': 20, 'AI': 20, 'Consumer': 15, 'Healthtech': 15,
    'Deeptech': 15, 'Climate': 15, 'Agritech': 12, 'Edtech': 8, 'Web3': 5,
  },
  india: 20,
  askRangeUsd: [500_000, 5_000_000],
};

const SECTOR_WORDS = {
  Fintech: ['fintech', 'payments', 'upi', 'lending', 'credit', 'insurance', 'insurtech', 'neobank', 'wealth', 'nbfc'],
  SaaS: ['saas', 'b2b software', 'workflow', 'crm', 'erp', 'subscription software', 'dashboard for'],
  AI: ['ai ', 'ai-', 'llm', 'genai', 'generative', 'machine learning', 'agents', 'agentic', 'copilot'],
  Consumer: ['d2c', 'consumer', 'brand', 'beauty', 'food', 'fashion', 'quick commerce', 'social app'],
  Healthtech: ['health', 'clinic', 'patient', 'diagnostic', 'hospital', 'medtech', 'pharma'],
  Deeptech: ['semiconductor', 'robotics', 'quantum', 'drone', 'space', 'hardware', 'chip'],
  Climate: ['climate', 'ev ', 'electric vehicle', 'solar', 'carbon', 'battery', 'renewable'],
  Agritech: ['agritech', 'agri', 'farmer', 'farm', 'crop', 'mandi', 'fpo'],
  Edtech: ['edtech', 'students', 'learning platform', 'upskilling', 'tutoring', 'exam prep'],
  Web3: ['web3', 'blockchain', 'crypto', 'token', 'defi'],
};

const CATEGORY_WORDS = {
  pitch: ['raising', 'fundraise', 'fundraising', 'pre-seed', 'seed round', 'series a', 'deck', 'investment', 'invest in', 'cap table', 'valuation', 'founder', 'arr', 'mrr'],
  vendor: ['our platform can help your team', 'transformation', 'demo of our', 'we help vcs', 'for your firm', 'pricing', 'proposal for blume', 'implement', 'consulting', 'automate your', 'free trial', 'book a demo'],
  partnership: ['partnership', 'partner with', 'collaborate', 'co-host', 'portfolio perks', 'ecosystem partner', 'mou'],
  event: ['invite you', 'speaker', 'panel', 'summit', 'conference', 'fireside', 'webinar', 'meetup'],
};

const INDIA_WORDS = ['india', 'bengaluru', 'bangalore', 'mumbai', 'delhi', 'gurgaon', 'gurugram', 'noida', 'pune', 'hyderabad', 'chennai', 'kolkata', 'ahmedabad', 'jaipur', 'kochi', 'tier 2', 'tier-2', 'bharat', 'inr', '₹', 'crore', 'lakh'];

const count = (text, words) => words.reduce((n, w) => n + (text.includes(w) ? 1 : 0), 0);

const AMOUNT = /(?:(\$|usd\s?|₹|inr\s?|rs\.?\s?))?(\d+(?:\.\d+)?)\s?(m|mn|million|k|cr|crore|crores|lakh|lakhs|l)?\b/gi;
const METRIC_AFTER = /^\s*(?:\/\s?month|per month|mrr|arr|gmv|revenue|users|customers|in revenue|in sales|monthly)/i;

function toUsd(symbol, num, unit) {
  const n = parseFloat(num);
  const u = (unit || '').toLowerCase();
  const rupee = /₹|inr|rs/i.test(symbol || '') || /^(cr|crore|crores|lakh|lakhs|l)$/.test(u);
  if (rupee) {
    if (!u) return null;
    const rupees = u.startsWith('c') ? n * 1e7 : n * 1e5;
    return Math.round(rupees / 85);               // approx INR → USD
  }
  if (!symbol && !u) return null;                 // a bare number is not an amount
  if (u.startsWith('m')) return n * 1e6;
  if (u === 'k') return n * 1e3;
  return symbol ? (n >= 1000 ? n : null) : null;
}

// Find the ask: prefer an amount right after a raise word, otherwise the first amount that isn't a metric.
export function parseAskUsd(text) {
  const t = text.replace(/(\d),(?=\d{3})/g, '$1');
  const amounts = [];
  for (const m of t.matchAll(AMOUNT)) {
    const usd = toUsd(m[1], m[2], m[3]);
    if (usd == null) continue;
    const before = t.slice(Math.max(0, m.index - 40), m.index).toLowerCase();
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 20);
    amounts.push({ usd, nearRaise: /(rais\w*|raise|round|seeking|looking for|ask(ing)?|cheque)\b[^.]*$/.test(before), metric: METRIC_AFTER.test(after) });
  }
  const pick = amounts.find(a => a.nearRaise && !a.metric) || amounts.find(a => !a.metric);
  return pick ? pick.usd : null;
}

function detectStage(t) {
  if (/pre[-\s]?seed/.test(t)) return 'Pre-seed';
  if (/series\s?a\b/.test(t)) return 'Series A';
  if (/series\s?b\b/.test(t)) return 'Series B';
  if (/\bseed\b/.test(t)) return 'Seed';
  return null;
}

function detectSector(t) {
  let best = null, bestN = 0;
  for (const [sector, words] of Object.entries(SECTOR_WORDS)) {
    const n = count(t, words);
    if (n > bestN) { best = sector; bestN = n; }
  }
  return best;
}

const NOT_COMPANY = /^(pre[-\s]?seed|seed|series\s?[a-d]|re|fwd|intro|introduction|speaker|invite|proposal|partnership)\b/i;

function detectCompany(subject, body, senderEmail, category) {
  const s = subject.match(/^([A-Z][\w&.\- ]{1,30}?)\s+[–—\-|]\s|^([A-Z][\w&.\- ]{1,30}?)\s*[:|]/);
  const subj = s && (s[1] || s[2]).trim();
  if (subj && category === 'pitch' && !NOT_COMPANY.test(subj)) return subj;
  const b = body.match(/(?:[Ff]ounder|[Cc]o-founder|CEO|CTO)\s*(?:&\s*\w+\s*)?(?:at|of|,)\s+([A-Z][\w&.\-]+(?:\s[A-Z][\w&.\-]+)?)/);
  if (b) return b[1].trim();
  const intro = body.match(/\b(?:[Ww]e are|[Ww]e're|[Ww]e’re|I'm building|I am building|[Bb]uilding)\s+([A-Z][\w&.\-]+)/);
  if (intro) return intro[1];
  const domain = (senderEmail || '').split('@')[1];
  if (domain && !/gmail|yahoo|outlook|hotmail/.test(domain)) {
    const name = domain.split('.')[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return null;
}

function detectTraction(body) {
  const hits = [];
  const re = /([₹$]?\s?\d[\d.,]*\s?(?:k|m|mn|cr|crore|lakh|%)?\+?\s?(?:arr|mrr|gmv|revenue|users|customers|paying customers|downloads|merchants|clinics|schools|farmers|stores|sellers|orders|students|mom|month[- ]on[- ]month|growth))/gi;
  for (const m of body.matchAll(re)) hits.push(m[1].trim());
  return hits.length ? [...new Set(hits)].slice(0, 3).join(' · ') : null;
}

function summarize(body) {
  const sentence = body.replace(/\s+/g, ' ').split(/(?<=[.!?])\s/)
    .find(s => s.length > 40 && !/^(hi|hello|dear)\b/i.test(s));
  return sentence ? sentence.slice(0, 220) : body.slice(0, 220);
}

export function classify(text) {
  const scores = Object.fromEntries(
    Object.entries(CATEGORY_WORDS).map(([c, words]) => [c, count(text, words)])
  );
  const [best, n] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return n === 0 ? 'other' : best;
}

export function scoreThesis(f) {
  if (f.category !== 'pitch') return { score: null, reasons: [] };
  const reasons = [];
  const add = (label, points) => reasons.push({ label, points });
  if (f.stage) add(`${f.stage} stage`, THESIS.stages[f.stage] ?? 0); else add('Stage unclear', 0);
  if (f.sector) add(`${f.sector} sector`, THESIS.sectors[f.sector] ?? 0); else add('Sector unclear', 0);
  if (f.geography === 'India') add('India-based', THESIS.india); else add('Not clearly India', 0);
  if (f.ask_usd) {
    const [lo, hi] = THESIS.askRangeUsd;
    const inRange = f.ask_usd >= lo && f.ask_usd <= hi;
    add(inRange ? 'Ask in cheque range' : 'Ask outside cheque range', inRange ? 15 : 0);
  }
  if (f.traction) add('Shares traction numbers', 15);
  const score = Math.min(100, reasons.reduce((s, r) => s + r.points, 0));
  return { score, reasons };
}

export function triageRules({ subject, body, sender_email }) {
  const text = `${subject}\n${body}`.toLowerCase();
  const category = classify(text);
  const fields = {
    method: 'rules',
    category,
    company: detectCompany(subject, body, sender_email, category),
    sector: category === 'pitch' ? detectSector(text) : null,
    stage: category === 'pitch' ? detectStage(text) : null,
    ask_usd: category === 'pitch' ? parseAskUsd(`${subject} ${body}`) : null,
    geography: count(text, INDIA_WORDS) > 0 ? 'India' : null,
    traction: category === 'pitch' ? detectTraction(body) : null,
    summary: summarize(body),
  };
  const { score, reasons } = scoreThesis(fields);
  return { ...fields, thesis_score: score, reasons };
}

const GEMINI_PROMPT = `You triage inbound email for an early-stage Indian venture fund.
Return JSON with keys: category (one of pitch, vendor, partnership, event, other),
company, sector (one of ${Object.keys(THESIS.sectors).join(', ')} or null),
stage (Pre-seed, Seed, Series A, Series B or null), ask_usd (number or null),
geography ("India" or a country, or null), traction (short string or null),
summary (one sentence, max 30 words). Use null when the email does not say.`;

export async function triageGemini(item, apiKey = process.env.GEMINI_API_KEY) {
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${GEMINI_PROMPT}\n\nSubject: ${item.subject}\nFrom: ${item.sender_email || ''}\n\n${item.body}` }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
      signal: AbortSignal.timeout(20_000),
    }
  );
  if (!res.ok) throw new Error(`Gemini ${res.status}`);
  const data = await res.json();
  const raw = JSON.parse(data.candidates[0].content.parts[0].text);
  const allowed = ['pitch', 'vendor', 'partnership', 'event', 'other'];
  const fields = {
    method: 'gemini',
    category: allowed.includes(raw.category) ? raw.category : 'other',
    company: raw.company || null,
    sector: raw.sector in THESIS.sectors ? raw.sector : null,
    stage: raw.stage in THESIS.stages ? raw.stage : null,
    ask_usd: typeof raw.ask_usd === 'number' ? raw.ask_usd : null,
    geography: raw.geography || null,
    traction: raw.traction || null,
    summary: raw.summary || null,
  };
  const { score, reasons } = scoreThesis(fields);
  return { ...fields, thesis_score: score, reasons };
}

export async function triage(item) {
  if (process.env.GEMINI_API_KEY) {
    try { return await triageGemini(item); }
    catch (e) { console.warn('Gemini failed, using rules:', e.message); }
  }
  return triageRules(item);
}

// Routing: pitches go to the partner covering the sector; everything else to the right team queue.
export function route(people, fields) {
  if (fields.category === 'pitch') {
    const owner = people.find(p => p.team === 'investments' && JSON.parse(p.sectors).includes(fields.sector));
    return owner || people.find(p => p.team === 'investments');
  }
  if (fields.category === 'vendor') return people.find(p => p.team === 'ops');
  return people.find(p => p.team === 'platform');
}
