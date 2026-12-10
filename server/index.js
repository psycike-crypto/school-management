const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const db = require('./db');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const rootDir = path.join(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const isProduction = process.env.NODE_ENV === 'production';
let sessionSecret = process.env.SESSION_SECRET;
if (isProduction && (!sessionSecret || sessionSecret.length < 32)) throw new Error('Set SESSION_SECRET to a random value of at least 32 characters in production.');
if (!sessionSecret) {
  const secretPath = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretPath)) sessionSecret = fs.readFileSync(secretPath, 'utf8');
  else { sessionSecret = crypto.randomBytes(48).toString('hex'); fs.writeFileSync(secretPath, sessionSecret, { mode: 0o600, flag: 'wx' }); }
}
if (isProduction) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ["'self'", 'https://fonts.gstatic.com'], imgSrc: ["'self'", 'data:', 'https://vaatiacollege.com.ng'], connectSrc: ["'self'"] } } }));
app.use(express.json({ limit: '100kb' }));
app.use(session({ name: 'vaatia.sid', secret: sessionSecret, resave: false, saveUninitialized: false, store: new SQLiteStore({ db: 'sessions.sqlite', dir: dataDir, table: 'sessions' }), cookie: { httpOnly: true, secure: isProduction, sameSite: 'strict', maxAge: 8 * 60 * 60 * 1000, path: '/' } }));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many login attempts. Try again later.' } });
const requestLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many join requests. Try again later.' } });
const activityClients = new Set();
const adminRoles = new Set(['admin', 'principal']);
const assignableRoles = new Set(['admin', 'principal', 'vpadmin', 'academics', 'dean', 'bursar', 'hostel', 'teacher', 'parent']);
const dummyHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);
function publish(eventName, data) {
  const packet = `event: ${eventName}\\ndata: ${JSON.stringify(data)}\\n\\n`;
  for (const response of activityClients) response.write(packet);
}
app.locals.publishActivity = publish;
function audit(req, action, resource, resourceId = null, details = null, actor = req.session.user) {
  const event = db.recordAudit({ actorId: actor?.id || null, actorEmail: actor?.email || null, action, resource, resourceId: resourceId == null ? null : String(resourceId), details, ipAddress: req.ip });
  publish('audit', event);
  return event;
}
function requireAuth(req, res, next) { if (!req.session.user) return res.status(401).json({ error: 'Authentication required.' }); next(); }
function requireRole(...allowed) { return (req, res, next) => allowed.includes(req.session.user?.role) ? next() : res.status(403).json({ error: 'You do not have permission to perform this action.' }); }
function requireCsrf(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin && origin !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'Cross-origin request rejected.' });
  const token = req.get('x-csrf-token');
  if (!token || !req.session.csrfToken || token.length !== req.session.csrfToken.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(req.session.csrfToken))) return res.status(403).json({ error: 'Invalid CSRF token. Refresh and retry.' });
  next();
}
app.use('/api', requireCsrf);
app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/auth/csrf', (req, res) => { if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex'); res.set('Cache-Control', 'no-store').json({ csrfToken: req.session.csrfToken }); });
app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = db.findUserForLogin(email);
    const passwordOk = await bcrypt.compare(password, user?.password_hash || dummyHash);
    if (!user || !user.is_active || !user.password_hash || !passwordOk) { audit(req, 'auth.login_failed', 'session', null, 'Invalid credentials.'); return res.status(401).json({ error: 'Invalid email or password.' }); }
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.user = { id: user.id, email: user.email, role: user.role, name: user.display_name };
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save((saveError) => { if (saveError) return next(saveError); audit(req, 'auth.login', 'session'); res.json({ user: req.session.user, csrfToken: req.session.csrfToken }); });
    });
  } catch (error) { next(error); }
});
app.get('/api/auth/me', (req, res) => req.session.user ? res.json({ user: req.session.user }) : res.status(401).json({ error: 'Not signed in.' }));
app.post('/api/auth/logout', requireAuth, (req, res, next) => { audit(req, 'auth.logout', 'session'); req.session.destroy((error) => { if (error) return next(error); res.clearCookie('vaatia.sid', { httpOnly: true, secure: isProduction, sameSite: 'strict', path: '/' }); res.status(204).end(); }); });

app.get('/api/students', requireAuth, (req, res) => {
  const user = req.session.user;
  if (adminRoles.has(user.role) || ['dean', 'academics'].includes(user.role)) return res.json(db.getStudents());
  if (user.role === 'parent') {
    const wards = db.db.prepare("SELECT assignment_value FROM user_assignments WHERE user_id = ? AND assignment_type = 'ward'").all(user.id).map((row) => row.assignment_value);
    if (!wards.length) return res.json([]);
    const placeholders = wards.map(() => '?').join(',');
    return res.json(db.db.prepare(`SELECT * FROM students WHERE id IN (${placeholders}) ORDER BY name`).all(...wards));
  }
  return res.status(403).json({ error: 'Student registry access is not assigned to this account.' });
});
app.get('/api/students/:id', requireAuth, (req, res) => {
  const user = req.session.user;
  if (user.role === 'parent') {
    const linked = db.db.prepare("SELECT 1 FROM user_assignments WHERE user_id=? AND assignment_type='ward' AND assignment_value=?").get(user.id, req.params.id);
    if (!linked) return res.status(404).json({ error: 'Student not found.' });
  } else if (!adminRoles.has(user.role) && !['dean', 'academics'].includes(user.role)) return res.status(403).json({ error: 'Student record access is not assigned to this account.' });
  const student = db.getStudentById(req.params.id);
  return student ? res.json(student) : res.status(404).json({ error: 'Student not found.' });
});
app.post('/api/students', requireAuth, requireRole('admin', 'principal', 'dean'), (req, res) => {
  const value = req.body || {};
  if (!String(value.id || '').trim() || !String(value.name || '').trim()) return res.status(400).json({ error: 'Student ID and name are required.' });
  const attendance = Number(value.attendance || 0);
  if (!Number.isInteger(attendance) || attendance < 0 || attendance > 100) return res.status(400).json({ error: 'Attendance must be an integer from 0 to 100.' });
  const { student, created } = db.saveStudent({ id: String(value.id).trim(), name: String(value.name).trim(), class_name: String(value.class_name || ''), house: String(value.house || ''), state: String(value.state || ''), fee_status: ['Paid','Part','Due'].includes(value.fee_status) ? value.fee_status : 'Due', attendance, status: String(value.status || 'Boarding'), jamb_score: String(value.jamb_score || '—'), notes: String(value.notes || '') });
  audit(req, created ? 'student.created' : 'student.updated', 'student', student.id, created ? 'Student record created.' : 'Student record updated.');
  res.status(created ? 201 : 200).json(student);
});
app.put('/api/students/:id', requireAuth, requireRole('admin', 'principal', 'dean'), (req, res) => {
  const existing = db.getStudentById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Student not found.' });
  const value = { ...existing, ...(req.body || {}), id: req.params.id };
  const attendance = Number(value.attendance || 0);
  if (!String(value.name || '').trim() || !Number.isInteger(attendance) || attendance < 0 || attendance > 100) return res.status(400).json({ error: 'Valid name and attendance (0–100) are required.' });
  const { student } = db.saveStudent({ ...value, name: String(value.name).trim(), attendance });
  audit(req, 'student.updated', 'student', student.id, 'Student record updated.'); res.json(student);
});
app.get('/api/vp', requireAuth, requireRole('admin', 'principal', 'vpadmin'), (req, res) => res.json(db.getVPData()));
app.post('/api/vp', requireAuth, requireRole('admin', 'principal', 'vpadmin'), (req, res) => { const payload = req.body; if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return res.status(400).json({ error: 'Expected a VP data object.' }); const saved = db.saveVPData(payload); audit(req, 'vp_data.updated', 'vp_data', 'vp', 'VP administration data updated.'); res.json(saved); });
app.get('/api/logbook', requireAuth, (req, res) => res.json(db.listLogbook()));
app.post('/api/logbook', requireAuth, (req, res) => { const category = String(req.body?.category || '').trim(); const subject = String(req.body?.subject || '').trim(); const body = String(req.body?.body || '').trim(); if (!category || category.length > 60 || !subject || subject.length > 160 || !body || body.length > 5000) return res.status(400).json({ error: 'Provide a category (max 60), subject (max 160), and entry (max 5000 characters).' }); const entry = db.createLogbook({ authorId: req.session.user.id, category, subject, body }); audit(req, 'logbook.created', 'logbook_entry', entry.id, `Category: ${category}`); publish('logbook', { id: entry.id, created_at: entry.created_at }); res.status(201).json(entry); });
app.get('/api/audit', requireAuth, requireRole('admin', 'principal'), (req, res) => res.json(db.listAudit(100)));
app.get('/api/activity/stream', requireAuth, (req, res) => { res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.flushHeaders(); res.write('event: ready\\ndata: {}\\n\\n'); activityClients.add(res); const heartbeat = setInterval(() => res.write(': heartbeat\\n\\n'), 25000); req.on('close', () => { clearInterval(heartbeat); activityClients.delete(res); }); });
app.post('/api/users', requireAuth, requireRole('admin', 'principal'), async (req, res, next) => { try { const email = String(req.body?.email || '').trim().toLowerCase(); const password = String(req.body?.password || ''); const role = String(req.body?.role || ''); const displayName = String(req.body?.display_name || '').trim(); if (!/^\\S+@\\S+\\.\\S+$/.test(email) || password.length < 12 || !assignableRoles.has(role) || !displayName || displayName.length > 100) return res.status(400).json({ error: 'Supply a valid email, 12+ character password, supported role, and display name.' }); const user = db.createUser({ email, passwordHash: await bcrypt.hash(password, 12), role, displayName }); audit(req, 'user.created', 'user', user.id, `Account created with role ${role}.`); res.status(201).json(user); } catch (error) { if (String(error.code) === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'An account with that email already exists.' }); next(error); } });
app.use('/api', require('./access-requests')({ db, requireAuth, requireRole, audit, publish }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use(express.static(rootDir, { index: false, dotfiles: 'deny', etag: true, maxAge: isProduction ? '1h' : 0 }));
app.get('*', (req, res) => res.sendFile(path.join(rootDir, 'index.html')));
app.use((error, req, res, next) => { console.error(error); if (res.headersSent) return next(error); res.status(500).json({ error: 'An unexpected server error occurred.' }); });
if (require.main === module) app.listen(PORT, () => console.log(`Vaatia Nexus listening on port ${PORT}`));
module.exports = app;
