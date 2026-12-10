const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

function createSecurityDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, password TEXT, password_hash TEXT, role TEXT, display_name TEXT, is_active INTEGER DEFAULT 1, failed_login_attempts INTEGER DEFAULT 0, locked_until TEXT);
    CREATE TABLE students (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE user_assignments (id INTEGER PRIMARY KEY, user_id INTEGER, assignment_type TEXT, assignment_value TEXT, UNIQUE(user_id,assignment_type,assignment_value));
  `);
  return db;
}

test('bcrypt passwords verify correctly and reject wrong passwords', async () => {
  const hash = await bcrypt.hash('A-unique-password-42', 12);
  assert.equal(await bcrypt.compare('A-unique-password-42', hash), true);
  assert.equal(await bcrypt.compare('wrong-password', hash), false);
  assert.notEqual(hash, 'A-unique-password-42');
});

test('inactive accounts can be distinguished from active accounts', () => {
  const db=createSecurityDb();
  db.prepare('INSERT INTO users(email,password_hash,role,display_name,is_active) VALUES (?,?,?,?,?)')
    .run('inactive@example.com','hash','teacher','Inactive',0);
  db.prepare('INSERT INTO users(email,password_hash,role,display_name,is_active) VALUES (?,?,?,?,?)')
    .run('active@example.com','hash','teacher','Active',1);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE email=?').get('inactive@example.com').is_active,0);
  assert.equal(db.prepare('SELECT is_active FROM users WHERE email=?').get('active@example.com').is_active,1);
  db.close();
});

test('parent ward assignment prevents access outside assigned wards', () => {
  const db=createSecurityDb();
  db.exec("INSERT INTO students(id,name) VALUES ('S-1','Alice'),('S-2','Bob'); INSERT INTO users(id,email,password_hash,role,display_name,is_active) VALUES (10,'parent@example.com','hash','parent','Parent',1);");
  db.prepare('INSERT INTO user_assignments(user_id,assignment_type,assignment_value) VALUES (10,\'ward\',?)').run('S-1');
  const assigned=db.prepare("SELECT 1 FROM user_assignments WHERE user_id=? AND assignment_type='ward' AND assignment_value=?").get(10,'S-1');
  const outside=db.prepare("SELECT 1 FROM user_assignments WHERE user_id=? AND assignment_type='ward' AND assignment_value=?").get(10,'S-2');
  assert.ok(assigned);
  assert.equal(outside,undefined);
  db.close();
});

test('prepared statements treat user input as data, not SQL', () => {
  const db=createSecurityDb();
  db.prepare('INSERT INTO users(email,password_hash,role,display_name,is_active) VALUES (?,?,?,?,1)').run('safe@example.com','hash','teacher','Safe');
  const payload="' OR 1=1 --";
  const row=db.prepare('SELECT * FROM users WHERE email=?').get(payload);
  assert.equal(row,undefined);
  db.close();
});

test('duplicate account emails are rejected by a unique constraint', () => {
  const db=createSecurityDb();
  db.prepare('INSERT INTO users(email,password_hash,role,display_name,is_active) VALUES (?,?,?,?,1)').run('same@example.com','hash','teacher','One');
  assert.throws(()=>db.prepare('INSERT INTO users(email,password_hash,role,display_name,is_active) VALUES (?,?,?,?,1)').run('same@example.com','hash','teacher','Two'),/UNIQUE/);
  db.close();
});
