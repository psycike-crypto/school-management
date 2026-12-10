# School management system — Vaatia Nexus

A same-origin school management application using SQLite, server-side authorization, account approval, audit records, a school logbook, and staff communication. The project is still under active hardening and must not be treated as certified or 100% secure.

## Run locally

Requires Node.js 20 or newer.

```sh
npm ci
BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='use-a-unique-password-of-12-or-more-characters' npm start
```

The initial administrator must be provisioned by a reviewed deployment process. Do not use the example email/password values. Existing legacy accounts without a password hash are deactivated and their old plaintext passwords are cleared by migration. The old demo login is removed.

## Database migrations

`server/db.js` initializes the fixed base SQLite schema, then immediately calls `server/migrations.js` before exporting database operations. Migrations are recorded in `schema_migrations`, each migration applies transactionally, and column additions check existing schema state to support legacy installs. Run `npm test` and `npm run check` before releases. Never edit a deployed schema manually; create a new numbered migration.

The default database is `data/school.db`; set `SCHOOL_DB_PATH` to an absolute path for deployment or isolated tests.

## Production deployment

Copy `.env.example` into a secrets manager, use a unique `SESSION_SECRET` of 32+ characters, run behind a trusted TLS reverse proxy, and restrict filesystem access to the data and backup volumes. Docker/Compose examples are provided but require an operational TLS proxy, secret storage, monitoring, and scheduled backup configuration. `npm run backup` creates a SQLite online backup; test restore procedures before production use.

## Security limitations

- Sessions, password hashing, CSRF, rate-limited login, prepared statements, server-side authorization, approved account workflows, parent-ward scoping, and staff-only chat are present in the secure implementation.
- Password recovery is not wired to a verified delivery channel. MFA is not implemented. Do not enable self-service account recovery until email verification and reset-token delivery have been reviewed.
- Audit events are in the application SQLite database and can be altered by someone with filesystem/database access; use external immutable log storage for strong audit guarantees.
- Staff chat can carry sensitive student data. Apply school privacy policies, retention rules, moderation, and access reviews; avoid storing unnecessary personal data in discussion messages.
- No 100% security guarantee is possible. Conduct independent security review, privacy/compliance review, restore testing, and monitored production rollout.

## Checks

```sh
npm run check
npm test
```
