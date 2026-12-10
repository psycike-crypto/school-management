const test=require('node:test');
const assert=require('node:assert/strict');
const Database=require('better-sqlite3');
const {migrate}=require('../server/migrations');

test('chat moderation and retention migration is idempotent and creates moderator grants',()=>{
  const db=new Database(':memory:');
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT,password TEXT DEFAULT '',role TEXT,display_name TEXT)");
  migrate(db);
  migrate(db);
  const columns=new Set(db.prepare('PRAGMA table_info(staff_messages)').all().map(c=>c.name));
  assert.ok(columns.has('deleted_at'));
  assert.ok(columns.has('deleted_by'));
  assert.ok(columns.has('moderation_reason'));
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staff_chat_moderators'").get());
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='staff_messages_retention_idx'").get());
  db.close();
});

test('moderator grants cascade when a staff account is removed',()=>{
  const db=new Database(':memory:');
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT,password TEXT DEFAULT '',role TEXT,display_name TEXT)");
  migrate(db);
  db.prepare('INSERT INTO users(id,email,role,display_name) VALUES (1,?,?,?)').run('admin@example.com','admin','Admin');
  db.prepare('INSERT INTO users(id,email,role,display_name) VALUES (2,?,?,?)').run('teacher@example.com','teacher','Teacher');
  db.prepare('INSERT INTO staff_chat_moderators(user_id,granted_by) VALUES (2,1)').run();
  db.prepare('DELETE FROM users WHERE id=2').run();
  assert.equal(db.prepare('SELECT 1 FROM staff_chat_moderators WHERE user_id=2').get(),undefined);
  db.close();
});
