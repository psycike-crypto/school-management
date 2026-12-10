const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, '..', 'data');
const dbPath = process.env.SCHOOL_DB_PATH || path.join(dataDir, 'school.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// PRAGMA identifiers cannot be supplied as bind parameters. Keep the table name
// restricted to the one schema table this migration inspects.
function hasColumn(table, column) {
  if (table !== 'users') throw new TypeError('Unsupported schema table.');
  return db.prepare('PRAGMA table_info(users)').all().some((row) => row.name === column);
}

function initialise() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password TEXT,
      role TEXT NOT NULL DEFAULT 'teacher',
      display_name TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS students (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, class_name TEXT, house TEXT, state TEXT,
      fee_status TEXT, attendance INTEGER, status TEXT, jamb_score TEXT, notes TEXT
    );
    CREATE TABLE IF NOT EXISTS classes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, level TEXT, teacher TEXT);
    CREATE TABLE IF NOT EXISTS houses (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL, capacity INTEGER DEFAULT 0, occupancy INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS staff (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT, department TEXT, phone TEXT, salary REAL);
    CREATE TABLE IF NOT EXISTS fee_records (id INTEGER PRIMARY KEY AUTOINCREMENT, student_id TEXT NOT NULL, student_name TEXT NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL, due_date TEXT, notes TEXT);
    CREATE TABLE IF NOT EXISTS attendance_records (id INTEGER PRIMARY KEY AUTOINCREMENT, student_id TEXT NOT NULL, student_name TEXT NOT NULL, date TEXT NOT NULL, present INTEGER NOT NULL, notes TEXT);
    CREATE TABLE IF NOT EXISTS vp_records (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, category TEXT, date TEXT, details TEXT);
    CREATE TABLE IF NOT EXISTS vp_data (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      actor_id INTEGER, actor_email TEXT, action TEXT NOT NULL, resource TEXT NOT NULL,
      resource_id TEXT, details TEXT, ip_address TEXT,
      FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS audit_events_time_idx ON audit_events(id DESC);
    CREATE TABLE IF NOT EXISTS logbook_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      author_id INTEGER NOT NULL, category TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS logbook_entries_time_idx ON logbook_entries(id DESC);
  `);

  // Existing prototype accounts used a shared, published password. Disable them rather
  // than silently preserving access; administrators must provision new credentials.
  if (!hasColumn('users', 'password_hash')) db.exec('ALTER TABLE users ADD COLUMN password_hash TEXT');
  if (!hasColumn('users', 'is_active')) db.exec('ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0');
  db.prepare("UPDATE users SET is_active = 0, password_hash = NULL WHERE password_hash IS NULL OR password_hash = ''").run();

  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || '';
  if (email && password && !db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    if (password.length < 12) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.');
    const hash = bcrypt.hashSync(password, 12);
    db.prepare('INSERT INTO users (email, password, password_hash, role, display_name, is_active) VALUES (?, NULL, ?, ?, ?, 1)')
      .run(email, hash, 'admin', process.env.BOOTSTRAP_ADMIN_NAME || 'School Administrator');
    recordAudit({ actorEmail: email, action: 'account.bootstrap', resource: 'user', details: 'Initial administrator account provisioned.' });
  }
}

function recordAudit({ actorId = null, actorEmail = null, action, resource, resourceId = null, details = null, ipAddress = null }) {
  const result = db.prepare(`INSERT INTO audit_events (actor_id, actor_email, action, resource, resource_id, details, ip_address)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(actorId, actorEmail, action, resource, resourceId, details, ipAddress);
  return db.prepare('SELECT id, occurred_at, actor_email, action, resource, resource_id, details FROM audit_events WHERE id = ?').get(result.lastInsertRowid);
}

initialise();

function findUserForLogin(email) {
  return db.prepare('SELECT id, email, password_hash, role, display_name, is_active FROM users WHERE email = ?').get(email);
}
function createUser({ email, passwordHash, role, displayName }) {
  const result = db.prepare('INSERT INTO users (email, password_hash, password, role, display_name, is_active) VALUES (?, ?, NULL, ?, ?, 1)')
    .run(email, passwordHash, role, displayName);
  return db.prepare('SELECT id, email, role, display_name FROM users WHERE id = ?').get(result.lastInsertRowid);
}
function getStudents() { return db.prepare('SELECT * FROM students ORDER BY name').all(); }
function getStudentById(id) { return db.prepare('SELECT * FROM students WHERE id = ?').get(id); }
function saveStudent(student) {
  const existing = getStudentById(student.id);
  db.prepare(`INSERT INTO students (id,name,class_name,house,state,fee_status,attendance,status,jamb_score,notes)
    VALUES (@id,@name,@class_name,@house,@state,@fee_status,@attendance,@status,@jamb_score,@notes)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,class_name=excluded.class_name,house=excluded.house,state=excluded.state,
    fee_status=excluded.fee_status,attendance=excluded.attendance,status=excluded.status,jamb_score=excluded.jamb_score,notes=excluded.notes`).run(student);
  return { student: getStudentById(student.id), created: !existing, previous: existing };
}
function getVPData() {
  const row = db.prepare('SELECT value FROM vp_data WHERE key = ?').get('vp');
  return row ? JSON.parse(row.value) : { expenses: [], staff: [], events: [] };
}
function saveVPData(payload) {
  db.prepare('INSERT INTO vp_data (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('vp', JSON.stringify(payload));
  return getVPData();
}
function listAudit(limit = 100, afterId = 0) {
  return db.prepare(`SELECT id, occurred_at, actor_email, action, resource, resource_id, details
    FROM audit_events WHERE id > ? ORDER BY id DESC LIMIT ?`).all(afterId, limit);
}
function listLogbook(limit = 100) {
  return db.prepare(`SELECT l.id,l.created_at,l.category,l.subject,l.body,u.display_name AS author
    FROM logbook_entries l JOIN users u ON u.id=l.author_id ORDER BY l.id DESC LIMIT ?`).all(limit);
}
function createLogbook({ authorId, category, subject, body }) {
  const result = db.prepare('INSERT INTO logbook_entries (author_id,category,subject,body) VALUES (?,?,?,?)').run(authorId, category, subject, body);
  return db.prepare(`SELECT l.id,l.created_at,l.category,l.subject,l.body,u.display_name AS author
    FROM logbook_entries l JOIN users u ON u.id=l.author_id WHERE l.id=?`).get(result.lastInsertRowid);
}

module.exports = { db, dbPath, recordAudit, findUserForLogin, createUser, getStudents, getStudentById, saveStudent, getVPData, saveVPData, listAudit, listLogbook, createLogbook };
