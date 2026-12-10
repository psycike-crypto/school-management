const fs = require('node:fs');
const path = require('node:path');

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);

  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((row) => row.name));

  function apply(name, sql) {
    if (applied.has(name)) return;
    const migrateTransaction = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(name);
    });
    migrateTransaction();
  }

  apply('001_user_security_columns', `
    ALTER TABLE users ADD COLUMN password_hash TEXT;
    ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE users ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE users ADD COLUMN locked_until TEXT;
    ALTER TABLE users ADD COLUMN last_login_at TEXT;
    ALTER TABLE users ADD COLUMN password_updated_at TEXT;
  `);

  apply('002_access_and_chat', `
    CREATE TABLE IF NOT EXISTS access_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      requested_role TEXT NOT NULL,
      requested_ward_id TEXT,
      requested_subjects TEXT,
      message TEXT,
      password_hash TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      reviewed_at TEXT,
      reviewed_by INTEGER,
      user_id INTEGER,
      FOREIGN KEY(reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS access_requests_status_created_idx ON access_requests(status,id DESC);

    CREATE TABLE IF NOT EXISTS subjects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );

    CREATE TABLE IF NOT EXISTS user_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      assignment_type TEXT NOT NULL CHECK(assignment_type IN ('ward','subject')),
      assignment_value TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE(user_id,assignment_type,assignment_value),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS user_assignments_user_idx ON user_assignments(user_id,assignment_type);

    CREATE TABLE IF NOT EXISTS staff_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      author_id INTEGER NOT NULL,
      topic TEXT NOT NULL CHECK(topic IN ('update','student_review','college_trend')),
      content TEXT NOT NULL,
      student_id TEXT,
      FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS staff_messages_id_idx ON staff_messages(id DESC);
  `);

  apply('003_password_reset', `
    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS password_reset_token_idx ON password_resets(token_hash,expires_at);
  `);

  apply('004_audit_indexes', `
    CREATE INDEX IF NOT EXISTS audit_actor_idx ON audit_events(actor_id,occurred_at);
    CREATE INDEX IF NOT EXISTS audit_resource_idx ON audit_events(resource,resource_id,occurred_at);
  `);

  apply('005_soft_delete_and_retention', `
    ALTER TABLE staff_messages ADD COLUMN deleted_at TEXT;
    ALTER TABLE staff_messages ADD COLUMN deleted_by INTEGER;
  `);

  return db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY id').all();
}

module.exports = { migrate };
