# DealDesk: inbound triage for a venture fund

A venture fund's inbox mixes founder pitches, vendor proposals ("enterprise AI transformation"), partnership offers and event invites. DealDesk turns that inbox into a working queue:

1. **Classify** every email as pitch, vendor, partnership, event or other.
2. **Extract** company, sector, stage, ask (USD or INR, normalised to USD), geography and traction.
3. **Score** pitches 0–100 against a configurable fund thesis, with a visible breakdown of every point.
4. **Route** pitches to the partner who covers the sector, vendor proposals to ops, and partnerships and events to the platform team.
5. **Track** status on a drag-and-drop pipeline, with notes and an append-only activity log.

Triage runs on a deterministic rule engine by default, so it works with no API key. Set `GEMINI_API_KEY` and it uses Gemini for extraction instead, falling back to the rules if the call fails. The thesis score is always computed in code, never by the model, so it stays explainable.

## Stack

- **Frontend:** React 19 + Vite, plain CSS
- **Backend:** Node 22 + Express 5
- **Database:** SQLite through Node's built-in `node:sqlite` (no native dependencies)
- **Tests:** `node:test` (`npm test`): rule-engine cases, INR/USD ask parsing, and the Gemini path (mocked: validation, code-side scoring, fallback)
- **Hosting:** Render (free web service), configured in `render.yaml`

## Data model

| Table | Purpose |
|---|---|
| `people` | Owners: partners (with the sectors they cover), platform team, ops desk |
| `inbound` | The raw email exactly as received, plus workflow state (`status`, `assignee_id`) |
| `triage_runs` | One row per triage attempt (rules or Gemini). The latest run is current |
| `activity` | Append-only log: received, triaged, routed, status changes, notes |
| `inbound_current` (view) | Each inbound joined to its latest triage run |

Raw input is kept separate from model output so emails can be re-triaged (for example after a rule or prompt change) without losing the original, and so rule and LLM results can be compared run by run. `CHECK` constraints keep status and category values valid at the database level.

## Run locally

```bash
npm install
npm run build
npm start            # http://localhost:3000
npm test             # rule-engine tests
```

For development with hot reload, run `npm run dev:server` and `npm run dev:client` in two terminals.

## Deploy to Render

1. Push this folder to a new GitHub repo.
2. On render.com, choose **New → Blueprint** and pick the repo. Render reads `render.yaml`.
3. Optionally add `GEMINI_API_KEY` when prompted. Leave it blank to use the rule engine.
4. Deploy. The app is live at `https://dealdesk-xxxx.onrender.com`.

On the free plan the disk is temporary, so the database resets to the demo data whenever the service restarts. That's fine for a demo. For persistence, attach a Render disk and set `DB_PATH` to a path on it.

All people and companies in the demo data are fictional.
