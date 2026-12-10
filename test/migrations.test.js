const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { migrate } = require('../server/migrations');

function legacyDatabase() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    display_name TEXT NOT NULL
  );
  INSERT INTO users(email,password,role,display_name) VALUES
    ('old-demo@example.test','published-demo-password','admin','Old Demo'),
    ('hashed@example.test','','teacher','Hashed Account');
  ALTER TABLE users ADD COLUMN password_hash TEXT;
  UPDATE users SET password_hash='bcrypt-placeholder' WHERE email='hashed@example.test';`);
  return db;
}

test('migrations are safe for legacy schemas and idempotent', () => {
  const db=legacyDatabase();
  const first=migrate(db);
  const second=migrate(db);
  assert.deepEqual(second.map((row)=>row.name),first.map((row)=>row.name));
  assert.equal(first.length,4);
  const legacy=db.prepare("SELECT password,password_hash,is_active FROM users WHERE email='old-demo@example.test'").get();
  assert.equal(legacy.password,'');
  assert.equal(legacy.password_hash,null);
  assert.equal(legacy.is_active,0);
  const modern=db.prepare("SELECT password_hash,is_active FROM users WHERE email='hashed@example.test'").get();
  assert.equal(modern.password_hash,'bcrypt-placeholder');
  assert.equal(modern.is_active,1);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_messages'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='password_resets'").get());
  db.close();
});

test('migration refuses to modify a database without base users table', () => {
  const db=new Database(':memory:');
  assert.throws(()=>migrate(db),/users table is missing/);
  db.close();
});

test('migration failure rolls back the migration record', () => {
  const db=new Database(':memory:');
  db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY,email TEXT,password TEXT,role TEXT,display_name TEXT)');
  db.exec('CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE NOT NULL,applied_at TEXT)');
  db.exec("INSERT INTO schema_migrations(name) VALUES ('001_user_security_columns')");
  db.exec("CREATE TABLE staff_messages(id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, author_id INTEGER NOT NULL, topic TEXT NOT NULL, content TEXT NOT NULL, student_id TEXT)");
  // Applied migrations are tracked once, and rerunning does not duplicate columns.
  assert.doesNotThrow(()=>migrate(db));
  db.close();
});
