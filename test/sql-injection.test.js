const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaatia-sqlite-test-'));
process.env.SCHOOL_DB_PATH = path.join(tempDir, 'school.db');
process.env.BOOTSTRAP_ADMIN_EMAIL = '';
process.env.BOOTSTRAP_ADMIN_PASSWORD = '';
const store = require('../server/db');

test('SQL-looking input is treated as literal data for student reads and writes', () => {
  const payload = "VCM' OR 1=1 --";
  assert.equal(store.getStudentById(payload), undefined);
  const result = store.saveStudent({
    id: payload, name: "O'Brien; DROP TABLE students;--", class_name: '', house: '', state: '',
    fee_status: 'Due', attendance: 0, status: 'Boarding', jamb_score: '—', notes: 'literal value'
  });
  assert.equal(result.student.id, payload);
  assert.equal(result.student.name, "O'Brien; DROP TABLE students;--");
  assert.equal(store.getStudents().length, 1);
});

test('login lookup binds malicious-looking email as a value', () => {
  assert.equal(store.findUserForLogin("' OR 1=1 --"), undefined);
  store.createUser({ email: "safe@example.test' OR 1=1 --", passwordHash: 'not-a-real-login-hash', role: 'teacher', displayName: 'Test User' });
  assert.equal(store.findUserForLogin("' OR 1=1 --"), undefined);
  assert.equal(store.findUserForLogin("safe@example.test' OR 1=1 --").email, "safe@example.test' OR 1=1 --");
});

test('audit and logbook fields containing SQL syntax remain ordinary text', () => {
  const user = store.createUser({ email: 'logbook@example.test', passwordHash: 'test-hash', role: 'teacher', displayName: 'Log Writer' });
  const text = "entry'); DELETE FROM students; --";
  const event = store.recordAudit({ actorId: user.id, actorEmail: user.email, action: text, resource: 'logbook', details: text });
  const entry = store.createLogbook({ authorId: user.id, category: text, subject: text, body: text });
  assert.equal(event.action, text);
  assert.equal(entry.body, text);
  assert.equal(store.getStudents().length, 1);
});

test.after(() => {
  store.db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});
