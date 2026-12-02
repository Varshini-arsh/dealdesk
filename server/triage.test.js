import { test } from 'node:test';
import assert from 'node:assert/strict';
import { triageRules, parseAskUsd, route } from './triage.js';
import { SAMPLES, PEOPLE } from './seed.js';

const people = PEOPLE.map((p, i) => ({ id: i + 1, ...p, sectors: JSON.stringify(p.sectors) }));
const bySubject = s => SAMPLES.find(x => x.subject.startsWith(s));

test('parses USD and INR asks', () => {
  assert.equal(parseAskUsd('raising a $2M seed'), 2_000_000);
  assert.equal(parseAskUsd('Raising $750K pre-seed'), 750_000);
  assert.equal(parseAskUsd('raising ₹8 Cr'), Math.round(8e7 / 85));
  assert.equal(parseAskUsd('no numbers here'), null);
});

test('fintech seed pitch: fields, high score, routed to fintech partner', () => {
  const f = triageRules(bySubject('Ledgerly'));
  assert.equal(f.category, 'pitch');
  assert.equal(f.company, 'Ledgerly');
  assert.equal(f.sector, 'Fintech');
  assert.equal(f.stage, 'Seed');
  assert.equal(f.ask_usd, 2_000_000);
  assert.equal(f.geography, 'India');
  assert.ok(f.traction);
  assert.ok(f.thesis_score >= 80, `score ${f.thesis_score}`);
  assert.equal(route(people, f).name, 'Ananya Rao');
});

test('AI pre-seed pitch goes to the AI/SaaS partner', () => {
  const f = triageRules(bySubject('StackOps'));
  assert.equal(f.category, 'pitch');
  assert.equal(f.stage, 'Pre-seed');
  assert.ok(['AI', 'SaaS'].includes(f.sector));
  assert.equal(route(people, f).name, 'Kabir Mehta');
});

test('vendor proposal is not scored and goes to ops', () => {
  const f = triageRules(bySubject('Enterprise AI'));
  assert.equal(f.category, 'vendor');
  assert.equal(f.thesis_score, null);
  assert.equal(route(people, f).team, 'ops');
});

test('event and partnership go to platform', () => {
  assert.equal(triageRules(bySubject('Speaker')).category, 'event');
  const p = triageRules(bySubject('Portfolio perks'));
  assert.equal(p.category, 'partnership');
  assert.equal(p.company, 'Cloudperks');
  assert.equal(p.sector, null);
  assert.equal(route(people, p).team, 'platform');
});

test('off-thesis pitch scores low', () => {
  const f = triageRules(bySubject('Series B'));
  assert.equal(f.category, 'pitch');
  assert.equal(f.company, 'HomeBot');
  assert.ok(f.thesis_score < 40, `score ${f.thesis_score}`);
});

test('ask prefers the raise amount over MRR, and handles lakh', () => {
  assert.equal(parseAskUsd('We are at $8k MRR. Now raising $1.5M seed.'), 1_500_000);
  assert.equal(parseAskUsd('raising 80 lakh pre-seed'), Math.round(8e6 / 85));
  assert.equal(parseAskUsd('Raising Rs 40 crore Series A. ₹6 Cr revenue'), Math.round(4e8 / 85));
  assert.equal(parseAskUsd('Pricing starts at $2,000/month'), null);
});

test('company detection: no hyphenated subject words, sentence-case intros', () => {
  const a = triageRules({ subject: 'Agritech pre-seed', body: "I'm founder of FarmLink in Nashik. Raising 80 lakh pre-seed. 1,200 farmers onboarded.", sender_email: 'x@gmail.com' });
  assert.equal(a.company, 'FarmLink');
  assert.equal(a.sector, 'Agritech');
  const b = triageRules({ subject: 'Series A – EV charging', body: 'We are ChargeGrid, Delhi. Raising Rs 40 crore Series A.', sender_email: 'x@gmail.com' });
  assert.equal(b.company, 'ChargeGrid');
  const c = triageRules({ subject: 'Seed – devtools', body: "We're Buildly from San Francisco, raising $3M seed.", sender_email: 'x@gmail.com' });
  assert.equal(c.company, 'Buildly');
});

test('Gemini path: parses JSON, validates fields, scores in code, falls back on error', async () => {
  const { triage } = await import('./triage.js');
  const item = bySubject('Ledgerly');
  const realFetch = globalThis.fetch;
  process.env.GEMINI_API_KEY = 'test-key';
  try {
    globalThis.fetch = async (_url, opts) => {
      assert.equal(opts.headers['x-goog-api-key'], 'test-key');
      const json = { category: 'pitch', company: 'Ledgerly', sector: 'Fintech', stage: 'Seed', ask_usd: 2000000,
        geography: 'India', traction: '₹1.2 Cr ARR', summary: 'Credit for kiranas.', thesis_score: 3 };
      return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] }) };
    };
    const g = await triage(item);
    assert.equal(g.method, 'gemini');
    assert.ok(g.thesis_score >= 80, 'score must come from code, not the model');

    globalThis.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ category: 'banana', sector: 'Mining' }) }] } }] }) });
    const bad = await triage(item);
    assert.equal(bad.category, 'other');
    assert.equal(bad.sector, null);

    globalThis.fetch = async () => ({ ok: false, status: 429 });
    const fb = await triage(item);
    assert.equal(fb.method, 'rules');
    assert.equal(fb.company, 'Ledgerly');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GEMINI_API_KEY;
  }
});
