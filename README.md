# Production and security limitations

VAATIA NEXUS now includes migrations, staff chat, account review, role scoping, CSRF, sessions, and audit records. No software can honestly promise 100% security or a 100/100 guarantee: security is continuous, and actual production readiness requires a code/security review, penetration test, legal/privacy review, TLS, secrets management, monitoring, disaster-recovery testing, and dependency updates.

## Deployment

1. Copy `.env.example` to the deployment secret manager and generate a 64-character SESSION_SECRET.
2. Use a trusted reverse proxy to terminate TLS and expose only the proxy publicly.
3. Mount `/secure/data` and `/secure/backups` on separate or backed-up persistent storage.
4. Run `npm ci`, `npm test`, and `npm run check` before every deployment.
5. Run `npm run backup` on a scheduled basis and test restoring it separately.
6. Configure log delivery and monitoring for failed logins, account approvals, permission failures, chat abuse, and server errors.

## Security controls

- CSRF, secure cookies, HttpOnly/SameSite session cookies, helmet, rate limits, server-side authorization, prepared SQL, password hashing, session regeneration, and staff-only chat checks are implemented.
- Password recovery must be wired to a verified email/SMS provider before production. Never generate reset links in browser URLs or expose reset tokens in logs.
- MFA is currently not enabled. TOTP/WebAuthn should be added and tested before accounts handle regulated financial or sensitive student data.
- Student chat messages may contain protected information; configure retention, moderation, access review, export, deletion, and privacy consent in school policy and operational procedures.
- Database filesystem access remains a trust boundary: external immutable logging and regular SQLite backups are required for stronger audit integrity.

## Testing

```sh
npm ci
npm run check
npm test
```

The test suite should cover authorization, login lockout, password reset, CSRF, ward scoping, subject scoping, account approval/rejection, chat permissions, SQL injection, and data retention before production.
