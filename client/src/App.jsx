import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const CATEGORY_LABEL = { pitch: 'Pitch', vendor: 'Vendor', partnership: 'Partnership', event: 'Event', other: 'Other' };
const STATUS_LABEL = { new: 'New', reviewing: 'Reviewing', meeting: 'Meeting', passed: 'Passed', archived: 'Archived' };

const money = n => n == null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : `$${Math.round(n / 1e3)}K`;
const ago = iso => {
  const s = (Date.now() - new Date(iso.replace(' ', 'T') + 'Z')) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

function Score({ value, size = 'md' }) {
  if (value == null) return <span className={`score score-none score-${size}`} title="Only pitches are scored">—</span>;
  const tone = value >= 70 ? 'high' : value >= 40 ? 'mid' : 'low';
  return <span className={`score score-${tone} score-${size}`} title="Thesis fit score">{value}</span>;
}

const Chip = ({ category }) => <span className={`chip chip-${category}`}>{CATEGORY_LABEL[category] || category}</span>;

export default function App() {
  const [view, setView] = useState('inbox');
  const [meta, setMeta] = useState(null);
  const [items, setItems] = useState([]);
  const [filter, setFilter] = useState({ category: '', q: '' });
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const [m, list] = await Promise.all([api.meta(), api.list(filter)]);
      setMeta(m); setItems(list); setError('');
    } catch (e) { setError(e.message); }
  }, [filter]);

  useEffect(() => { refresh(); }, [refresh]);

  return (
    <div className="shell">
      <aside className="nav">
        <div className="brand">
          <span className="logo" aria-hidden>
            <svg viewBox="0 0 32 32"><rect width="32" height="32" rx="8" /><path d="M9 10h14M9 16h10M9 22h6" /></svg>
          </span>
          <div>
            <strong>DealDesk</strong>
            <small>Inbound triage</small>
          </div>
        </div>
        <nav>
          {[['inbox', 'Inbox'], ['pipeline', 'Pitch pipeline'], ['new', 'Add inbound']].map(([k, label]) => (
            <button key={k} className={view === k ? 'active' : ''} onClick={() => setView(k)}>{label}</button>
          ))}
        </nav>
        {meta && (
          <div className="workload">
            <h4>Open by owner</h4>
            {meta.byOwner.map(o => (
              <div key={o.name} className="workload-row">
                <span>{o.name}</span><b>{o.n}</b>
              </div>
            ))}
          </div>
        )}
        <p className="nav-foot">Demo data: all people and companies are fictional.</p>
      </aside>

      <main>
        {error && <div className="error">{error}</div>}
        {meta && view !== 'new' && <Stats stats={meta.stats} />}
        {view === 'inbox' && <Inbox items={items} filter={filter} setFilter={setFilter} onOpen={setOpenId} />}
        {view === 'pipeline' && <Pipeline items={items} meta={meta} onOpen={setOpenId} onMoved={refresh} />}
        {view === 'new' && <NewInbound onCreated={async id => { await refresh(); setView('inbox'); setOpenId(id); }} />}
      </main>

      {openId && meta && (
        <Detail id={openId} meta={meta} onClose={() => setOpenId(null)} onChanged={refresh} />
      )}
    </div>
  );
}

function Stats({ stats }) {
  const cells = [
    ['Inbound', stats.total], ['Untouched', stats.fresh], ['Pitches', stats.pitches],
    ['Vendor proposals', stats.vendors], ['Avg. thesis fit', stats.avg_score ?? '—'],
  ];
  return (
    <section className="stats">
      {cells.map(([label, v]) => <div key={label}><span>{label}</span><b>{v ?? 0}</b></div>)}
    </section>
  );
}

function Inbox({ items, filter, setFilter, onOpen }) {
  return (
    <section>
      <header className="section-head">
        <h1>Inbox</h1>
        <input
          className="search" placeholder="Search company, subject or text…" value={filter.q}
          onChange={e => setFilter(f => ({ ...f, q: e.target.value }))}
        />
      </header>
      <div className="filters">
        {['', 'pitch', 'vendor', 'partnership', 'event', 'other'].map(c => (
          <button key={c} className={filter.category === c ? 'on' : ''} onClick={() => setFilter(f => ({ ...f, category: c }))}>
            {c ? CATEGORY_LABEL[c] : 'All'}
          </button>
        ))}
      </div>
      <div className="table">
        <div className="row head">
          <span>Fit</span><span>From / subject</span><span>Type</span><span>Owner</span><span>Status</span><span>Received</span>
        </div>
        {items.length === 0 && <p className="empty">Nothing here yet.</p>}
        {items.map(it => (
          <button key={it.id} className={`row ${it.status === 'new' ? 'unread' : ''}`} onClick={() => onOpen(it.id)}>
            <span><Score value={it.thesis_score} /></span>
            <span className="subject">
              <b>{it.company || it.sender_name || 'Unknown sender'}</b>
              <em>{it.subject}</em>
            </span>
            <span><Chip category={it.category} /></span>
            <span className="muted">{it.assignee_name || 'Unassigned'}</span>
            <span><span className={`status status-${it.status}`}>{STATUS_LABEL[it.status]}</span></span>
            <span className="muted">{ago(it.received_at)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Pipeline({ items, meta, onOpen, onMoved }) {
  const pitches = items.filter(i => i.category === 'pitch');
  const [dragId, setDragId] = useState(null);
  const drop = async status => {
    if (dragId == null) return;
    await api.update(dragId, { status });
    setDragId(null);
    onMoved();
  };
  return (
    <section>
      <header className="section-head"><h1>Pitch pipeline</h1><p className="hint">Drag a card to move it.</p></header>
      <div className="board">
        {(meta?.statuses || []).map(s => (
          <div key={s} className="column" onDragOver={e => e.preventDefault()} onDrop={() => drop(s)}>
            <h3>{STATUS_LABEL[s]} <span>{pitches.filter(p => p.status === s).length}</span></h3>
            {pitches.filter(p => p.status === s).map(p => (
              <article key={p.id} className="card" draggable onDragStart={() => setDragId(p.id)} onClick={() => onOpen(p.id)}>
                <div className="card-top"><b>{p.company || 'Unknown'}</b><Score value={p.thesis_score} size="sm" /></div>
                <p>{[p.sector, p.stage, p.ask_usd && money(p.ask_usd)].filter(Boolean).join(' · ') || 'Details unclear'}</p>
                <small>{p.assignee_name}</small>
              </article>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Detail({ id, meta, onClose, onChanged }) {
  const [item, setItem] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get(id).then(setItem), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const change = async body => {
    setBusy(true);
    try { await api.update(id, body); await load(); onChanged(); } finally { setBusy(false); }
  };
  const retriage = async () => {
    setBusy(true);
    try { await api.retriage(id); await load(); onChanged(); } finally { setBusy(false); }
  };

  return (
    <div className="overlay" onClick={onClose}>
      <aside className="drawer" onClick={e => e.stopPropagation()}>
        {!item ? <p className="empty">Loading…</p> : (
          <>
            <header className="drawer-head">
              <div>
                <Chip category={item.category} />
                <h2>{item.company || item.sender_name || 'Unknown sender'}</h2>
                <p className="muted">{item.subject}</p>
              </div>
              <button className="close" onClick={onClose} aria-label="Close">×</button>
            </header>

            {item.summary && <p className="summary">{item.summary}</p>}

            <div className="controls">
              <label>Status
                <select value={item.status} disabled={busy} onChange={e => change({ status: e.target.value })}>
                  {meta.statuses.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                </select>
              </label>
              <label>Owner
                <select value={item.assignee_id ?? ''} disabled={busy} onChange={e => change({ assignee_id: Number(e.target.value) })}>
                  {meta.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            </div>

            {item.category === 'pitch' && (
              <section className="block">
                <div className="block-head"><h4>Thesis fit</h4><Score value={item.thesis_score} size="lg" /></div>
                <ul className="reasons">
                  {item.reasons.map(r => (
                    <li key={r.label}>
                      <span>{r.label}</span>
                      <span className="bar"><i style={{ width: `${Math.min(100, r.points * 4)}%` }} /></span>
                      <b>+{r.points}</b>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="block">
              <h4>Extracted</h4>
              <dl className="fields">
                <dt>Sector</dt><dd>{item.sector || '—'}</dd>
                <dt>Stage</dt><dd>{item.stage || '—'}</dd>
                <dt>Ask</dt><dd>{money(item.ask_usd)}</dd>
                <dt>Geography</dt><dd>{item.geography || '—'}</dd>
                <dt>Traction</dt><dd>{item.traction || '—'}</dd>
                <dt>From</dt><dd>{[item.sender_name, item.sender_email].filter(Boolean).join(' · ') || '—'}</dd>
              </dl>
              <p className="method">Triaged by {item.method === 'gemini' ? 'Gemini' : 'rule engine'} · {item.runs.length} run{item.runs.length > 1 ? 's' : ''}
                <button className="link" disabled={busy} onClick={retriage}>Re-run triage</button>
              </p>
            </section>

            <section className="block">
              <h4>Original email</h4>
              <pre className="email">{item.body}</pre>
            </section>

            <section className="block">
              <h4>Activity</h4>
              <form className="note" onSubmit={async e => { e.preventDefault(); if (note.trim()) { await change({ note }); setNote(''); } }}>
                <input value={note} onChange={e => setNote(e.target.value)} placeholder="Add a note…" />
                <button disabled={busy || !note.trim()}>Add</button>
              </form>
              <ol className="timeline">
                {[...item.activity].reverse().map(a => (
                  <li key={a.id}><b>{a.action}</b>{a.detail && <span> · {a.detail}</span>}<small>{ago(a.at)}</small></li>
                ))}
              </ol>
            </section>
          </>
        )}
      </aside>
    </div>
  );
}

const EXTRA_SAMPLES = [
  {
    label: 'Healthtech seed pitch',
    sender_name: 'Dr. Kavya Menon', sender_email: 'kavya@pulsecare.in',
    subject: 'PulseCare – Seed, remote cardiac monitoring for Tier 2 clinics',
    body: `Hi,\n\nI'm a cardiologist and co-founder at PulseCare. We give small clinics in Tier 2 India a ₹999/month wearable ECG service with AI-flagged alerts reviewed by our doctors.\n\nWe are raising ₹12 Cr seed. 210 clinics live, 40% month-on-month growth in monitored patients. Based in Kochi.\n\nWould love to share our deck.\nKavya`,
  },
  {
    label: 'AI tooling vendor',
    sender_name: 'Growth at PromptPilot', sender_email: 'growth@promptpilot.ai',
    subject: 'Automate your memo writing with AI',
    body: `Hello Blume team,\n\nWe help VCs automate your investment memo writing and portfolio monitoring with GenAI copilots. Book a demo this week and get a free trial for your whole firm.\n\nPricing starts at $2,000/month.\n\nCheers,\nPromptPilot`,
  },
];

function NewInbound({ onCreated }) {
  const blank = { sender_name: '', sender_email: '', subject: '', body: '' };
  const [form, setForm] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }));

  const submit = async e => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { const { id } = await api.create(form); setForm(blank); onCreated(id); }
    catch (e2) { setErr(e2.message); }
    finally { setBusy(false); }
  };

  return (
    <section className="new">
      <header className="section-head"><h1>Add inbound</h1></header>
      <p className="hint">Paste any email: a founder pitch, a vendor proposal, an event invite. DealDesk classifies it, pulls out the details, scores pitches against the fund thesis and routes it to an owner.</p>
      <div className="samples">
        <span>Try a sample:</span>
        {EXTRA_SAMPLES.map(s => (
          <button key={s.label} type="button" onClick={() => setForm({ sender_name: s.sender_name, sender_email: s.sender_email, subject: s.subject, body: s.body })}>{s.label}</button>
        ))}
      </div>
      <form onSubmit={submit} className="form">
        <div className="two">
          <label>Sender name<input value={form.sender_name} onChange={set('sender_name')} /></label>
          <label>Sender email<input type="email" value={form.sender_email} onChange={set('sender_email')} /></label>
        </div>
        <label>Subject<input required value={form.subject} onChange={set('subject')} /></label>
        <label>Email body<textarea required rows={12} value={form.body} onChange={set('body')} /></label>
        {err && <div className="error">{err}</div>}
        <button className="primary" disabled={busy}>{busy ? 'Triaging…' : 'Triage and route'}</button>
      </form>
    </section>
  );
}
