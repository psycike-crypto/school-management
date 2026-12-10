const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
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

if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

let sessionSecret = process.env.SESSION_SECRET;
if (isProduction && (!sessionSecret || sessionSecret.length < 32)) {
  throw new Error('SESSION_SECRET must contain at least 32 characters in production');
}
if (!sessionSecret) {
  const secretPath = path.join(dataDir, '.session-secret');
  if (fs.existsSync(secretPath)) sessionSecret = fs.readFileSync(secretPath, 'utf8').trim();
  else {
    sessionSecret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretPath, sessionSecret, { mode: 0o600, flag: 'wx' });
  }
}

if (isProduction) app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'https://vaatiacollege.com.ng'],
      connectSrc: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: '100kb' }));
app.use(session({
  name: 'vaatia.sid',
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore({ db: 'sessions.sqlite', dir: dataDir, table: 'sessions' }),
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'strict',
    maxAge: 8 * 60 * 60 * 1000,
    path: '/'
  }
}));

const activityClients = new Set();
const STAFF_ROLES = new Set(['admin', 'principal', 'vpadmin', 'academics', 'dean', 'bursar', 'hostel', 'teacher']);
const ADMIN_ROLES = new Set(['admin', 'principal']);
const ASSIGNABLE_ROLES = new Set(['admin', 'principal', 'vpadmin', 'academics', 'dean', 'bursar', 'hostel', 'teacher', 'parent']);
const dummyHash = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), 10);

function publish(eventName, data) {
  const packet = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const response of activityClients) {
    if (!response.destroyed) response.write(packet);
  }
}

function audit(req, action, resource, resourceId = null, details = null, actor = req.session?.user) {
  const event = db.recordAudit({
    actorId: actor?.id || null,
    actorEmail: actor?.email || null,
    action,
    resource,
    resourceId: resourceId == null ? null : String(resourceId),
    details,
    ipAddress: req.ip
  });
  publish('audit', event);
  return event;
}

function requireAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ error: 'Authentication required.' });
  next();
}

function requireRole(...allowed) {
  return (req, res, next) => {
    if (!allowed.includes(req.session?.user?.role)) {
      return res.status(403).json({ error: 'You do not have permission to perform this action.' });
    }
    next();
  };
}

function requireCsrf(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    const expected = `${req.protocol}://${req.get('host')}`;
    if (origin !== expected) return res.status(403).json({ error: 'Cross-origin request rejected.' });
  }
  const token = req.get('x-csrf-token');
  if (!token || !req.session.csrfToken || token.length !== req.session.csrfToken.length) {
    return res.status(403).json({ error: 'Invalid CSRF token.' });
  }
  if (!crypto.timingSafeEqual(Buffer.from(token), Buffer.from(req.session.csrfToken))) {
    return res.status(403).json({ error: 'Invalid CSRF token.' });
  }
  next();
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Try again later.' }
});

app.use('/api', requireCsrf);

app.get('/api/health', (req, res) => {
  const result = db.db.prepare('SELECT 1 AS ok').get();
  res.set('Cache-Control', 'no-store').json({ ok: result.ok === 1 });
});

app.get('/api/auth/csrf', (req, res) => {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  res.set('Cache-Control', 'no-store').json({ csrfToken: req.session.csrfToken });
});

app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const user = db.findUserForLogin(email);
    const passwordMatches = await bcrypt.compare(password, user?.password_hash || dummyHash);

    if (!user || user.is_active !== 1 || !user.password_hash || !passwordMatches) {
      audit(req, 'auth.login_failed', 'session', null, 'Invalid credentials or inactive account.');
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.user = { id: user.id, email: user.email, role: user.role, name: user.display_name };
      req.session.csrfToken = crypto.randomBytes(32).toString('hex');
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        db.db.prepare('UPDATE users SET last_login_at=?,failed_login_attempts=0,locked_until=NULL WHERE id=?')
          .run(new Date().toISOString(), user.id);
        audit(req, 'auth.login', 'session');
        res.set('Cache-Control', 'no-store').json({ user: req.session.user, csrfToken: req.session.csrfToken });
      });
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: 'Not signed in.' });
  res.set('Cache-Control', 'no-store').json({ user: req.session.user });
});

app.post('/api/auth/logout', requireAuth, (req, res, next) => {
  audit(req, 'auth.logout', 'session');
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie('vaatia.sid', { httpOnly: true, secure: isProduction, sameSite: 'strict', path: '/' });
    res.status(204).end();
  });
});

app.get('/api/students', requireAuth, (req, res) => {
  const role = req.session.user.role;
  if (ADMIN_ROLES.has(role) || role === 'dean' || role === 'academics') {
    return res.json(db.getStudents());
  }
  if (role === 'parent') {
    const wardRows = db.db.prepare("SELECT assignment_value FROM user_assignments WHERE user_id=? AND assignment_type='ward'")
      .all(req.session.user.id);
    if (!wardRows.length) return res.json([]);
    const placeholders = wardRows.map(() => '?').join(',');
    return res.json(db.db.prepare(`SELECT * FROM students WHERE id IN (${placeholders}) ORDER BY name`).all(...wardRows.map((row) => row.assignment_value)));
  }
  return res.status(403).json({ error: 'You are not assigned to the student registry.' });
});

app.get('/api/students/:id', requireAuth, (req, res) => {
  const role = req.session.user.role;
  if (role === 'parent') {
    const linked = db.db.prepare("SELECT 1 FROM user_assignments WHERE user_id=? AND assignment_type='ward' AND assignment_value=?")
      .get(req.session.user.id, req.params.id);
    if (!linked) return res.status(404).json({ error: 'Student not found.' });
  } else if (!ADMIN_ROLES.has(role) && role !== 'dean' && role !== 'academics') {
    return res.status(403).json({ error: 'Student record access is not assigned to this account.' });
  }
  const student = db.getStudentById(req.params.id);
  return student ? res.json(student) : res.status(404).json({ error: 'Student not found.' });
});

app.post('/api/students', requireAuth, requireRole('admin', 'principal', 'dean'), (req, res) => {
  const value = req.body || {};
  const id = String(value.id || '').trim();
  const name = String(value.name || '').trim();
  const attendance = Number(value.attendance || 0);
  if (!id || !name || id.length > 40 || name.length > 120) {
    return res.status(400).json({ error: 'Valid student ID and name are required.' });
  }
  if (!Number.isInteger(attendance) || attendance < 0 || attendance > 100) {
    return res.status(400).json({ error: 'Attendance must be an integer from 0 to 100.' });
  }
  const { student, created } = db.saveStudent({
    id,
    name,
    class_name: String(value.class_name || '').slice(0, 80),
    house: String(value.house || '').slice(0, 80),
    state: String(value.state || '').slice(0, 80),
    fee_status: ['Paid', 'Part', 'Due'].includes(value.fee_status) ? value.fee_status : 'Due',
    attendance,
    status: String(value.status || 'Boarding').slice(0, 80),
    jamb_score: String(value.jamb_score || '—').slice(0, 20),
    notes: String(value.notes || '').slice(0, 2000)
  });
  audit(req, created ? 'student.created' : 'student.updated', 'student', student.id);
  res.status(created ? 201 : 200).json(student);
});

app.put('/api/students/:id', requireAuth, requireRole('admin', 'principal', 'dean'), (req, res) => {
  const existing = db.getStudentById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Student not found.' });
  const attendance = Number(req.body?.attendance ?? existing.attendance ?? 0);
  const name = String(req.body?.name ?? existing.name).trim();
  if (!name || name.length > 120 || !Number.isInteger(attendance) || attendance < 0 || attendance > 100) {
    return res.status(400).json({ error: 'Valid name and attendance are required.' });
  }
  const { student } = db.saveStudent({
    ...existing,
    ...req.body,
    id: req.params.id,
    name,
    attendance
  });
  audit(req, 'student.updated', 'student', student.id);
  res.json(student);
});

app.get('/api/vp', requireAuth, requireRole('admin', 'principal', 'vpadmin'), (req, res) => res.json(db.getVPData()));
app.post('/api/vp', requireAuth, requireRole('admin', 'principal', 'vpadmin'), (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Expected an object.' });
  }
  const saved = db.saveVPData(req.body);
  audit(req, 'vp_data.updated', 'vp_data', 'vp');
  res.json(saved);
});

app.get('/api/logbook', requireAuth, (req, res) => res.json(db.listLogbook()));
app.post('/api/logbook', requireAuth, (req, res) => {
  const category = String(req.body?.category || '').trim();
  const subject = String(req.body?.subject || '').trim();
  const body = String(req.body?.body || '').trim();
  if (!category || category.length > 60 || !subject || subject.length > 160 || !body || body.length > 5000) {
    return res.status(400).json({ error: 'Provide valid category, subject, and log entry text.' });
  }
  const entry = db.createLogbook({ authorId: req.session.user.id, category, subject, body });
  audit(req, 'logbook.created', 'logbook_entry', entry.id, `Category: ${category}`);
  publish('logbook', { id: entry.id, created_at: entry.created_at });
  res.status(201).json(entry);
});

app.get('/api/audit', requireAuth, requireRole('admin', 'principal'), (req, res) => res.json(db.listAudit(100)));

app.get('/api/activity/stream', requireAuth, (req, res) => {
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('event: ready\ndata: {}\n\n');
  activityClients.add(res);
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    activityClients.delete(res);
  });
});

app.post('/api/users', requireAuth, requireRole('admin', 'principal'), async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || '');
    const displayName = String(req.body?.display_name || '').trim();
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 254 || password.length < 12 || password.length > 200 || !ASSIGNABLE_ROLES.has(role) || !displayName || displayName.length > 100) {
      return res.status(400).json({ error: 'Supply a valid email, 12–200 character password, assigned role, and display name.' });
    }
    if (db.db.prepare('SELECT id FROM users WHERE email=?').get(email)) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }
    const user = db.createUser({ email, passwordHash: await bcrypt.hash(password, 12), role, displayName });
    audit(req, 'user.created', 'user', user.id, `Account created with role ${role}.`);
    res.status(201).json(user);
  } catch (error) {
    next(error);
  }
});

app.use('/api', require('./access-requests')({ db, requireAuth, requireRole, audit, publish }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use(express.static(rootDir, { index: false, dotfiles: 'deny', etag: true, maxAge: isProduction ? '1h' : 0 }));
app.get('*', (req, res) => res.sendFile(path.join(rootDir, 'index.html')));

app.use((error, req, res, next) => {
  console.error(error);
  if (res.headersSent) return next(error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

function bootstrapAdmin() {
  const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || '');
  if (!email || !password) return;
  if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 12) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are invalid');
  }
  if (db.db.prepare('SELECT id FROM users WHERE email=?').get(email)) return;
  const passwordHash = bcrypt.hashSync(password, 12);
  const user = db.createUser({
    email,
    passwordHash,
    role: 'admin',
    displayName: String(process.env.BOOTSTRAP_ADMIN_NAME || 'School Administrator').slice(0, 100)
  });
  db.recordAudit({ actorEmail: email, action: 'account.bootstrap', resource: 'user', resourceId: String(user.id), details: 'Initial administrator provisioned from deployment variables.' });
}
bootstrapAdmin();

if (require.main === module) {
  app.listen(PORT, () => console.log(`VAATIA NEXUS listening on port ${PORT}`));
}

module.exports = app;
