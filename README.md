# School management system — Vaatia Nexus

A same-origin school management app with server-managed sessions, SQLite persistence, role-checked APIs, a live audit trail, school logbook, administrator-reviewed account access, and a staff-only group chat.

## Run locally

Use Node.js 18 or newer. Install dependencies, configure the initial administrator, and run:

```sh
npm install
BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='use-a-unique-password-of-12-or-more-characters' npm start
```

Open <http://localhost:3000>. The bootstrap account is created only when the email is not already present. Existing prototype accounts are disabled during migration because the old shared demo password was public. Do not reuse the example password. The administrator retains the custom email configured during bootstrap; it is not shown as a public join-request role.

## Access workflow

Staff and parents request accounts with their registered email. The request is reviewed by the administrator/principal; parent accounts are linked to an approved ward and teacher accounts to approved subjects. Parents cannot access staff-only routes.

## Staff room

The **Staff room** is available only to authenticated staff roles; parent accounts are denied by both the UI and API. It supports administrator/principal staff-wide updates, staff student-review conversations, and college trend sharing. Messages are persisted in SQLite and the UI checks for new messages every four seconds. A student ID can be included for a review, but avoid putting sensitive student details in group chat and follow school privacy policy. All messages are audited. This is an in-app staff discussion feed, not an external Gmail/Google Chat integration.

## Security and operations

- Passwords are bcrypt-hashed. Login is rate-limited; sessions are stored in SQLite and use HttpOnly, SameSite=Strict cookies with an eight-hour lifetime.
- In production set `NODE_ENV=production`, `SESSION_SECRET` to a unique random value of at least 32 characters, and serve behind trusted TLS.
- Mutating API requests require CSRF tokens and same-origin requests. Role checks and parent-to-ward data scoping are enforced server-side.
- `/api/audit` is admin/principal-only. The audit trail is append-only through the application API, but users with direct filesystem/database access can alter SQLite data. For high-assurance records, ship audit events to separately controlled storage.
- User-supplied SQL values use prepared statements. Never concatenate request data into SQL; allowlist any future dynamic identifiers.

## API overview

- Auth: `GET /api/auth/csrf`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- Access requests: `POST /api/access-requests`, `GET /api/access-requests` (admin/principal), `POST /api/access-requests/:id/decision` (admin/principal)
- Staff room: `GET /api/staff-chat/messages`, `POST /api/staff-chat/messages` (staff only)
- Other: student endpoints, `GET/POST /api/logbook`, `GET /api/audit`, `GET /api/activity/stream`, `GET/POST /api/vp`

Back up `data/school.db` and `data/sessions.sqlite` using a SQLite-aware method. Keep `data/` private and never commit it. The PostgreSQL `server/schema.sql` is not used by this SQLite runtime.
