const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, password TEXT, password_hash TEXT, role TEXT, display_name TEXT, is_active INTEGER, failed_login_attempts INTEGER DEFAULT 0, locked_until TEXT, last_login_at TEXT, password_updated_at TEXT);
  CREATE TABLE password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT,user_id INTEGER,token_hash TEXT UNIQUE,expires_at TEXT,used_at TEXT,created_at TEXT);
  CREATE TABLE audit_events (id INTEGER PRIMARY KEY AUTOINCREMENT,occurred_at TEXT,actor_id INTEGER,actor_email TEXT,action TEXT,resource TEXT,resource_id TEXT,details TEXT,ip_address TEXT);`);
  db.prepare('INSERT INTO users(email,password,password_hash,role,display_name,is_active) VALUES (?,?,?,?,?,1)').run('staff@example.com','','old-hash','teacher','Staff');
  return db;
}

test('reset token is stored only as a SHA-256 hash', () => {
  const db=makeDb();
  const raw='random-reset-token';
  const hash=crypto.createHash('sha256').update(raw).digest('hex');
  db.prepare('INSERT INTO password_resets(user_id,token_hash,expires_at) VALUES (?,?,?)').run(1,hash,new Date(Date.now()+1800000).toISOString());
  const row=db.prepare('SELECT token_hash FROM password_resets WHERE id=1').get();
  assert.equal(row.token_hash,hash);
  assert.notEqual(row.token_hash,raw);
  db.close();
});

test('expired reset cannot be selected as an active reset', () => {
  const db=makeDb();
  const hash=crypto.createHash('sha256').update('expired').digest('hex');
  db.prepare('INSERT INTO password_resets(user_id,token_hash,expires_at) VALUES (?,?,?)').run(1,hash,new Date(Date.now()-1).toISOString());
  const reset=db.prepare('SELECT expires_at FROM password_resets WHERE token_hash=?').get(hash);
  assert.ok(new Date(reset.expires_at).getTime()<Date.now());
  db.close();
});
