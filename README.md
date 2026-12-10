# School management system — Vaatia Nexus

A same-origin school management app with server-managed sessions, SQLite persistence, role-checked APIs, a live audit trail, and a school logbook.

## Run locally

Use Node.js 18 or newer. Install dependencies, configure the initial administrator, and run:

```sh
npm install
BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='use-a-unique-password-of-12-or-more-characters' npm start
```

Open <http://localhost:3000>. The bootstrap account is created only when the email is not already present. Existing prototype accounts are disabled during migration because the old shared demo password was public. Do not reuse the example password. Create additional accounts using the authenticated administrator endpoint `POST /api/users` (JSON fields: `email`, `password`, `role`, `display_name`). Supported roles: `admin`, `principal`, `vpadmin`, `academics`, `dean`, `bursar`, `hostel`, `teacher`, `parent`.

In production, set `NODE_ENV=production` and a unique `SESSION_SECRET` of at least 32 characters. Terminate TLS at the app or trusted reverse proxy; secure cookies are enabled in production. Back up `data/school.db` and `data/sessions.sqlite` using a SQLite-aware backup procedure. Keep the `data/` directory private and never commit it.

## SQL injection protections

All SQL containing request, session, or user-supplied values uses SQLite prepared statements and bound parameters. User-provided values are never concatenated into SQL strings. SQL schema setup uses fixed application-owned statements; the migration's `PRAGMA table_info` is restricted to the fixed `users` identifier. Use the same rule for future filters or sort fields: parameterize values, and allowlist SQL identifiers/operators because they cannot be bound as values.

Regression tests submit SQL-looking values to account lookup, student CRUD, audit events, and logbook storage and check that they remain literal data and do not alter query behavior. Run them with:

```sh
npm test
npm run check
```

## Security and operations

- Passwords are hashed with bcrypt; the app no longer has demo credentials or client-side identity/role assertions.
- Login is rate-limited; sessions are stored in SQLite, regenerated after login, and use HttpOnly, SameSite=Strict cookies with an eight-hour lifetime.
- Mutating API requests require a session CSRF token and same-origin requests. Student and VP endpoints enforce server-side roles.
- `/api/audit` is restricted to administrators/principals. Audit events record authentication outcomes and supported data changes. The UI receives live events via Server-Sent Events at `/api/activity/stream`.
- `/api/logbook` lets authenticated users read and add timestamped entries; entries are attributed to the signed-in user.
- The audit trail is append-only through the application API, but administrators with direct database/filesystem access can alter SQLite data. For high-assurance records, ship audit events to separately controlled, backed-up storage.

## API overview

- `GET /api/health`
- `GET /api/auth/csrf`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- `GET /api/students`, `GET /api/students/:id`, `POST /api/students`, `PUT /api/students/:id`
- `GET /api/vp`, `POST /api/vp`
- `GET /api/logbook`, `POST /api/logbook`
- `GET /api/audit` (admin/principal), `GET /api/activity/stream` (authenticated)
- `POST /api/users` (admin/principal)

Login and other mutation requests must include the CSRF token returned by `GET /api/auth/csrf` in `X-CSRF-Token`; successful login returns a rotated token.

## Database

SQLite data is stored in `data/school.db`; session data is stored in `data/sessions.sqlite`. The database location can be overridden with `SCHOOL_DB_PATH` (useful for isolated tests). Existing school records are retained. The earlier PostgreSQL `server/schema.sql` is not used by this SQLite runtime.
