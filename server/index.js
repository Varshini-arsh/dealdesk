import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { openDb } from './db.js';
import { triage, route, THESIS } from './triage.js';
import { PEOPLE, SAMPLES } from './seed.js';

const db = openDb();
const STATUSES = ['new', 'reviewing', 'meeting', 'passed', 'archived'];

const log = (inboundId, action, detail = null) =>
  db.prepare('INSERT INTO activity (inbound_id, action, detail) VALUES (?, ?, ?)').run(inboundId, action, detail);

const people = () => db.prepare('SELECT * FROM people ORDER BY id').all();

function saveRun(inboundId, f) {
  db.prepare(`INSERT INTO triage_runs
    (inbound_id, method, category, company, sector, stage, ask_usd, geography, traction, summary, thesis_score, reasons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    inboundId, f.method, f.category, f.company, f.sector, f.stage, f.ask_usd,
    f.geography, f.traction, f.summary, f.thesis_score, JSON.stringify(f.reasons));
}

async function ingest(item) {
  const { lastInsertRowid: id } = db.prepare(
    'INSERT INTO inbound (sender_name, sender_email, subject, body) VALUES (?, ?, ?, ?)'
  ).run(item.sender_name || null, item.sender_email || null, item.subject, item.body);
  log(id, 'received', item.sender_email || item.sender_name);
  const f = await triage(item);
  saveRun(id, f);
  log(id, 'triaged', `${f.category} via ${f.method}${f.thesis_score != null ? `, score ${f.thesis_score}` : ''}`);
  const owner = route(people(), f);
  if (owner) {
    db.prepare('UPDATE inbound SET assignee_id = ? WHERE id = ?').run(owner.id, id);
    log(id, 'routed', owner.name);
  }
  return Number(id);
}

async function seedIfEmpty() {
  if (db.prepare('SELECT COUNT(*) n FROM people').get().n === 0) {
    const ins = db.prepare('INSERT INTO people (name, team, sectors) VALUES (?, ?, ?)');
    for (const p of PEOPLE) ins.run(p.name, p.team, JSON.stringify(p.sectors));
  }
  if (db.prepare('SELECT COUNT(*) n FROM inbound').get().n === 0) {
    for (const s of SAMPLES) await ingest(s);
  }
}

const shape = r => r && ({ ...r, reasons: JSON.parse(r.reasons || '[]') });

const app = express();
app.use(express.json({ limit: '200kb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, ai: Boolean(process.env.GEMINI_API_KEY) }));

app.get('/api/inbound', (req, res) => {
  const { category, status, q } = req.query;
  const where = [], args = [];
  if (category) { where.push('category = ?'); args.push(category); }
  if (status) { where.push('status = ?'); args.push(status); }
  if (q) { where.push('(subject LIKE ? OR body LIKE ? OR company LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  const sql = `SELECT * FROM inbound_current ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
               ORDER BY (status = 'new') DESC, COALESCE(thesis_score, -1) DESC, id DESC`;
  res.json(db.prepare(sql).all(...args).map(shape));
});

app.get('/api/inbound/:id', (req, res) => {
  const item = shape(db.prepare('SELECT * FROM inbound_current WHERE id = ?').get(req.params.id));
  if (!item) return res.status(404).json({ error: 'Not found' });
  item.activity = db.prepare('SELECT * FROM activity WHERE inbound_id = ? ORDER BY id').all(item.id);
  item.runs = db.prepare('SELECT id, created_at, method, category, thesis_score FROM triage_runs WHERE inbound_id = ? ORDER BY id DESC').all(item.id);
  res.json(item);
});

app.post('/api/inbound', async (req, res) => {
  const { subject, body } = req.body || {};
  if (!subject?.trim() || !body?.trim()) return res.status(400).json({ error: 'Subject and body are required' });
  if (body.length > 20_000) return res.status(400).json({ error: 'Email body is too long' });
  const id = await ingest(req.body);
  res.status(201).json({ id });
});

app.patch('/api/inbound/:id', (req, res) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM inbound WHERE id = ?').get(id);
  if (!cur) return res.status(404).json({ error: 'Not found' });
  const { status, assignee_id, note } = req.body || {};
  if (status !== undefined) {
    if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Bad status' });
    if (status !== cur.status) {
      db.prepare('UPDATE inbound SET status = ? WHERE id = ?').run(status, id);
      log(id, 'status', `${cur.status} → ${status}`);
    }
  }
  if (assignee_id !== undefined && assignee_id !== cur.assignee_id) {
    const p = db.prepare('SELECT name FROM people WHERE id = ?').get(assignee_id);
    if (!p) return res.status(400).json({ error: 'Unknown person' });
    db.prepare('UPDATE inbound SET assignee_id = ? WHERE id = ?').run(assignee_id, id);
    log(id, 'reassigned', p.name);
  }
  if (note?.trim()) log(id, 'note', note.trim().slice(0, 1000));
  res.json({ ok: true });
});

app.post('/api/inbound/:id/retriage', async (req, res) => {
  const item = db.prepare('SELECT * FROM inbound WHERE id = ?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  const f = await triage(item);
  saveRun(item.id, f);
  log(item.id, 're-triaged', `${f.category} via ${f.method}`);
  res.json({ ok: true });
});

app.get('/api/meta', (_req, res) => {
  const stats = db.prepare(`SELECT
      COUNT(*) total,
      SUM(status = 'new') fresh,
      SUM(category = 'pitch') pitches,
      SUM(category = 'vendor') vendors,
      ROUND(AVG(CASE WHEN category = 'pitch' THEN thesis_score END)) avg_score
    FROM inbound_current`).get();
  const byOwner = db.prepare(`SELECT COALESCE(assignee_name, 'Unassigned') name, COUNT(*) n
    FROM inbound_current WHERE status NOT IN ('passed','archived') GROUP BY name ORDER BY n DESC`).all();
  res.json({ people: people().map(p => ({ ...p, sectors: JSON.parse(p.sectors) })), statuses: STATUSES, thesis: THESIS, stats, byOwner });
});

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', 'client', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

await seedIfEmpty();
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`DealDesk on http://localhost:${port}`));
