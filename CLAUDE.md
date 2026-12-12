# see.tv

A public video library served from this home PC (Node.js + Express, node:sqlite, plain HTML). The build plan, in phases, is `plan.html`.

## Working here

- Run the site: `node src/server.js` (public site on http://127.0.0.1:3000, admin on http://127.0.0.1:3001). Run tests: `node --test`.
- Admin password: `node scripts/set-admin-password.js` (stores only the hash in `.env`, copies the password to the clipboard).
- `npm run ...` may fail on this PC while the system `ComSpec` variable points at `C:\xampp`; call `node` directly.
- Settings live in `.env` (see `.env.example`); never commit it. Videos and the database live in `C:\seetv-data\`, outside the repo.
- The public server only reads. Admin features go on a separate server bound to 127.0.0.1 that the public tunnel never points at.

## Agent skills

### Issue tracker

Issues and specs are local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
