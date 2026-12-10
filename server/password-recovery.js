const crypto = require('node:crypto');

async function sendResetEmail(email, resetUrl) {
  const host = process.env.SMTP_HOST;
  if (!host) throw new Error('SMTP is not configured');
  let nodemailer;
  try { nodemailer = require('nodemailer'); } catch { throw new Error('Email dependency is not installed'); }
  const transporter = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || 'false') === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: email,
    subject: 'VAATIA NEXUS password reset',
    text: `A password reset was requested for your VAATIA NEXUS account. Open this link within 30 minutes:\n\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
    html: `<p>A password reset was requested for your VAATIA NEXUS account.</p><p><a href="${resetUrl}">Reset your password</a></p><p>This link expires in 30 minutes. If you did not request this, ignore this email.</p>`
  });
}

module.exports = function passwordRecoveryRoutes({ app, db, requireAuth, requireRole, audit }) {
  const sql = db.db;
  const REQUEST_LIMIT = 5;

  app.post('/api/auth/password-reset/request', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerEmail?.() || String(req.body?.email || '').trim().toLowerCase();
    const generic = { ok: true, message: 'If the account exists and email delivery is configured, reset instructions will be sent.' };
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254) return res.status(200).json(generic);

    const user = sql.prepare('SELECT id,email,is_active FROM users WHERE email=?').get(email);
    if (user?.is_active === 1) {
      const rawToken = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      sql.prepare('UPDATE password_resets SET used_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE user_id=? AND used_at IS NULL').run(user.id);
      sql.prepare('INSERT INTO password_resets (user_id,token_hash,expires_at) VALUES (?,?,?)')
        .run(user.id, tokenHash, new Date(Date.now() + 30 * 60 * 1000).toISOString());
      const baseUrl = String(process.env.PUBLIC_APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
      try {
        await sendResetEmail(email, `${baseUrl}/reset-password.html?token=${encodeURIComponent(rawToken)}&email=${encodeURIComponent(email)}`);
        audit(req, 'auth.password_reset_requested', 'user', user.id, 'Password-reset email requested.');
      } catch (error) {
        audit(req, 'auth.password_reset_email_failed', 'user', user.id, 'Password reset requested but email delivery failed.');
      }
    }
    return res.status(200).json(generic);
  });

  app.post('/api/auth/password-reset/confirm', async (req, res, next) => {
    try {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const rawToken = String(req.body?.token || '').trim();
      const password = String(req.body?.password || '');
      if (!/^\S+@\S+\.\S+$/.test(email) || !rawToken || password.length < 12 || password.length > 200) {
        return res.status(400).json({ error: 'A valid email, reset token, and 12–200 character password are required.' });
      }
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const reset = sql.prepare(`SELECT r.id,r.user_id,r.expires_at,u.email,u.is_active
        FROM password_resets r JOIN users u ON u.id=r.user_id
        WHERE r.token_hash=? AND r.used_at IS NULL AND u.email=?`).get(tokenHash, email);
      if (!reset || reset.is_active !== 1 || new Date(reset.expires_at).getTime() <= Date.now()) {
        return res.status(400).json({ error: 'This reset link is invalid or has expired.' });
      }
      const bcrypt = require('bcryptjs');
      const passwordHash = await bcrypt.hash(password, 12);
      const transaction = sql.transaction(() => {
        sql.prepare('UPDATE users SET password_hash=?,password=\'\',password_updated_at=?,failed_login_attempts=0,locked_until=NULL WHERE id=?')
          .run(passwordHash, new Date().toISOString(), reset.user_id);
        sql.prepare("UPDATE password_resets SET used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(reset.id);
        sql.prepare("UPDATE password_resets SET used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=? AND used_at IS NULL").run(reset.user_id);
      });
      transaction();
      audit(req, 'auth.password_reset_completed', 'user', reset.user_id, 'Password reset by email link.');
      res.json({ ok: true, message: 'Password updated. Sign in with your new password.' });
    } catch (error) { next(error); }
  });

  app.post('/api/users/:id/reset-password', requireAuth, requireRole('admin', 'principal'), async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const password = String(req.body?.password || '');
      if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid user ID.' });
      if (password.length < 12 || password.length > 200) return res.status(400).json({ error: 'Password must contain 12–200 characters.' });
      const user = sql.prepare('SELECT id,email,display_name,is_active FROM users WHERE id=?').get(id);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const bcrypt = require('bcryptjs');
      const passwordHash = await bcrypt.hash(password, 12);
      const transaction = sql.transaction(() => {
        sql.prepare('UPDATE users SET password_hash=?,password=\'\',password_updated_at=?,failed_login_attempts=0,locked_until=NULL,is_active=1 WHERE id=?')
          .run(passwordHash, new Date().toISOString(), id);
        sql.prepare("UPDATE password_resets SET used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=? AND used_at IS NULL").run(id);
      });
      transaction();
      audit(req, 'auth.password_reset_admin', 'user', id, `Administrator reset password for ${user.email}.`);
      res.json({ ok: true, message: `Password reset for ${user.display_name}.` });
    } catch (error) { next(error); }
  });

  return app;
};
