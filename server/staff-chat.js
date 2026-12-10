const express = require('express');

const STAFF_ROLES = new Set(['admin', 'principal', 'vpadmin', 'academics', 'dean', 'bursar', 'hostel', 'teacher']);
const TOPICS = new Set(['update', 'student_review', 'college_trend']);

module.exports = function staffChatRoutes({ db, requireAuth, audit, publish }) {
  const router = express.Router();
  const sql = db.db;

  sql.exec(`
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
  `);

  function requireStaff(req, res, next) {
    if (!STAFF_ROLES.has(req.session.user?.role)) return res.status(403).json({ error: 'Staff accounts only. Parent accounts cannot access the staff room.' });
    next();
  }

  router.get('/staff-chat/messages', requireAuth, requireStaff, (req, res) => {
    const parsedAfter = Number.parseInt(req.query.after_id, 10);
    const afterId = Number.isSafeInteger(parsedAfter) && parsedAfter > 0 ? parsedAfter : 0;
    const messages = afterId
      ? sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,u.display_name AS author,u.role AS author_role
          FROM staff_messages m JOIN users u ON u.id=m.author_id WHERE m.id > ? ORDER BY m.id ASC LIMIT 100`).all(afterId)
      : sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,u.display_name AS author,u.role AS author_role
          FROM (SELECT * FROM staff_messages ORDER BY id DESC LIMIT 100) m JOIN users u ON u.id=m.author_id ORDER BY m.id ASC`).all();
    res.set('Cache-Control', 'no-store').json(messages);
  });

  router.post('/staff-chat/messages', requireAuth, requireStaff, (req, res) => {
    const topic = String(req.body?.topic || '').trim();
    const content = String(req.body?.content || '').trim();
    const studentId = String(req.body?.student_id || '').trim();
    if (!TOPICS.has(topic)) return res.status(400).json({ error: 'Choose an update, student review, or college trend.' });
    if (!content || content.length > 3000) return res.status(400).json({ error: 'Message must contain 1–3000 characters.' });
    if (topic === 'update' && !['admin', 'principal'].includes(req.session.user.role)) return res.status(403).json({ error: 'Only administrators and the principal can send staff-wide updates.' });
    if (studentId && (studentId.length > 40 || !db.getStudentById(studentId))) return res.status(400).json({ error: 'Student ID was not found. Leave it blank for a general discussion.' });

    const result = sql.prepare('INSERT INTO staff_messages (author_id,topic,content,student_id) VALUES (?,?,?,?)')
      .run(req.session.user.id, topic, content, studentId || null);
    const message = sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,u.display_name AS author,u.role AS author_role
      FROM staff_messages m JOIN users u ON u.id=m.author_id WHERE m.id=?`).get(result.lastInsertRowid);
    audit(req, `staff_chat.${topic}`, 'staff_message', message.id, studentId ? `Student record ${studentId}.` : 'Staff room message.');
    publish('staff_chat', { id: message.id });
    res.status(201).json(message);
  });

  return router;
};
