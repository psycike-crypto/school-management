# School management system — Vaatia Nexus

A same-origin school management app with server-managed sessions, SQLite persistence, role-checked APIs, a live audit trail, school logbook, and administrator-reviewed account access.

## Run locally

Use Node.js 18 or newer. Install dependencies, configure the initial administrator, and run:

```sh
npm install
BOOTSTRAP_ADMIN_EMAIL=admin@example.com BOOTSTRAP_ADMIN_PASSWORD='use-a-unique-password-of-12-or-more-characters' npm start
```

Open <http://localhost:3000>. The bootstrap account is created only when the email is not already present. Existing prototype accounts are disabled during migration because the old shared demo password was public. Do not reuse the example password. The administrator retains the custom email configured during bootstrap; it is not shown as a public join-request role.

## Account access workflow

1. Staff or a parent/guardian opens **Request an account**, submits their name, registered Gmail or school email, requested role, and a Vaatia Nexus password.
2. Parent applicants provide a student ID; teacher applicants list their subjects. Passwords are bcrypt-hashed immediately and are never displayed to reviewers.
3. An administrator or principal reviews the request in **Join requests**, verifies identity, chooses the approved role, and confirms the student's ward link or the teacher's exact subjects.
4. Approval creates and activates the account using the submitted password and stores the approved scope. Rejection removes the pending password hash.
5. Parents only see linked wards through the student endpoints. Teachers receive assigned subjects in their session workspace; the broad student registry is restricted. Add explicit student-subject/class enrolment before implementing subject-specific grades or attendance.

Users request permitted non-administrator roles only. Create the first administrator from environment variables. Additional accounts can be provisioned by administrators with `POST /api/users`.

## Security and operations

- Passwords are hashed with bcrypt; login is rate-limited and session IDs rotate on sign-in.
- Sessions are stored in SQLite and use HttpOnly, SameSite=Strict cookies with an eight-hour lifetime. In production set `NODE_ENV=production` and a unique `SESSION_SECRET` of at least 32 characters, and serve behind trusted TLS.
- Mutating API requests require a session CSRF token and same-origin requests. Role checks and parent-to-ward data scoping are enforced server-side.
- `/api/audit` is admin/principal-only. The feed streams audit activity to logged-in UI sessions; the server exposes account requests only to admins/principals.
- `/api/logbook` records timestamped entries attributed to the signed-in user.
- SQL with request-supplied values uses prepared statements/bound values. Keep dynamic SQL identifiers allowlisted.
- The audit trail is append-only through the application API, but direct filesystem/database administrators could change SQLite data. For high-assurance records, ship audit events to separately controlled storage.

## API overview

- Authentication: `GET /api/auth/csrf`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- Access requests: `POST /api/access-requests` (public, rate-limited), `GET /api/access-requests` (admin/principal), `POST /api/access-requests/:id/decision` (admin/principal), `GET /api/my-assignments`
- Students: `GET /api/students`, `GET /api/students/:id`, `POST /api/students`, `PUT /api/students/:id`
- Records: `GET/POST /api/logbook`, `GET /api/audit`, `GET /api/activity/stream`, `GET/POST /api/vp`
- Administration: `POST /api/users`

Bootstrap and account join requests use a unique password of at least 12 characters. Back up `data/school.db` and `data/sessions.sqlite` using a SQLite-aware method, keep `data/` private, and never commit it. The earlier PostgreSQL `server/schema.sql` is not used by this SQLite runtime.
