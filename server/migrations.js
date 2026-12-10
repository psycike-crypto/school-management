const MIGRATIONS = [
  {
    name: '001_user_security_columns',
    up(db) {
      const existing = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
      const additions = [
        ['password_hash', 'TEXT'],
        ['is_active', 'INTEGER NOT NULL DEFAULT 0'],
        ['failed_login_attempts', 'INTEGER NOT NULL DEFAULT 0'],
        ['locked_until', 'TEXT'],
        ['last_login_at', 'TEXT'],
        ['password_updated_at', 'TEXT']
      ];
      for (const [name, type] of additions) {
        if (!existing.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
      }

      // Legacy accounts used published plaintext demo passwords. Keep the legacy
      // column only for compatibility with old NOT NULL schemas, but erase values
      // and leave passwordless accounts disabled until explicitly re-provisioned.
      db.prepare(`UPDATE users SET password = '' WHERE EXISTS (
        SELECT 1 FROM pragma_table_info('users') WHERE name = 'password'
      ) AND (password_hash IS NULL OR password_hash = '')`).run();
      db.prepare(`UPDATE users SET is_active = 0 WHERE password_hash IS NULL OR password_hash = ''`).run();
    }
  },
  {
    name: '002_access_audit_logbook_and_chat',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          actor_id INTEGER,
          actor_email TEXT,
          action TEXT NOT NULL,
          resource TEXT NOT NULL,
          resource_id TEXT,
          details TEXT,
          ip_address TEXT,
          FOREIGN KEY(actor_id) REFERENCES users(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS audit_events_time_idx ON audit_events(id DESC);

        CREATE TABLE IF NOT EXISTS logbook_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          author_id INTEGER NOT NULL,
          category TEXT NOT NULL,
          subject TEXT NOT NULL,
          body TEXT NOT NULL,
          FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS logbook_entries_time_idx ON logbook_entries(id DESC);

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
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          author_id INTEGER NOT NULL,
          topic TEXT NOT NULL CHECK(topic IN ('update','student_review','college_trend')),
          content TEXT NOT NULL,
          student_id TEXT,
          FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS staff_messages_id_idx ON staff_messages(id DESC);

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
    }
  },
  {
    name: '003_staff_chat_moderation_columns',
    up(db) {
      const columns = new Set(db.prepare('PRAGMA table_info(staff_messages)').all().map((column) => column.name));
      if (!columns.has('deleted_at')) db.exec('ALTER TABLE staff_messages ADD COLUMN deleted_at TEXT');
      if (!columns.has('deleted_by')) db.exec('ALTER TABLE staff_messages ADD COLUMN deleted_by INTEGER');
    }
  },
  {
    name: '004_audit_query_indexes',
    up(db) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS audit_actor_idx ON audit_events(actor_id,occurred_at);
        CREATE INDEX IF NOT EXISTS audit_resource_idx ON audit_events(resource,resource_id,occurred_at);
      `);
    }
  }
];

function migrate(db) {
  const usersTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (!usersTable) throw new Error('Cannot migrate school database: users table is missing. Initialize the base database schema first.');

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`);

  const hasMigration = db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?');
  const insertMigration = db.prepare('INSERT INTO schema_migrations (name) VALUES (?)');
  for (const migration of MIGRATIONS) {
    if (hasMigration.get(migration.name)) continue;
    const apply = db.transaction(() => {
      migration.up(db);
      insertMigration.run(migration.name);
    });
    apply();
  }
  return db.prepare('SELECT name,applied_at FROM schema_migrations ORDER BY id').all();
}

module.exports = { migrate };
