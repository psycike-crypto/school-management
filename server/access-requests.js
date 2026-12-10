const express = require('express');
const bcrypt = require('bcryptjs');

const REQUESTABLE_ROLES = new Set(['teacher', 'parent', 'bursar', 'hostel', 'academics', 'dean', 'vpadmin']);
const ASSIGNABLE_ROLES = new Set(['teacher', 'parent', 'bursar', 'hostel', 'academics', 'dean', 'vpadmin']);

module.exports = function accessRequestRoutes({ db, requireAuth, requireRole, audit, publish }) {
  const router = express.Router();
  const sql = db.db;

  sql.exec(`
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
    CREATE INDEX IF NOT EXISTS access_requests_status_created_idx ON access_requests(status, id DESC);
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
      UNIQUE(user_id, assignment_type, assignment_value),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS user_assignments_user_idx ON user_assignments(user_id, assignment_type);
  `);

  router.post('/access-requests', async (req, res, next) => {
    try {
      const fullName = String(req.body?.full_name || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const role = String(req.body?.role || '').trim();
      const password = String(req.body?.password || '');
      const wardId = String(req.body?.ward_id || '').trim();
      const subjects = [...new Set((Array.isArray(req.body?.subjects) ? req.body.subjects : String(req.body?.subjects || '').split(',')).map((value) => String(value).trim()).filter(Boolean))].slice(0, 10);
      const message = String(req.body?.message || '').trim().slice(0, 1000);
      if (!fullName || fullName.length > 100 || !/^\S+@\S+\.\S+$/.test(email) || email.length > 254 || !REQUESTABLE_ROLES.has(role) || password.length < 12 || password.length > 200) {
        return res.status(400).json({ error: 'Enter your name, a valid email, a 12+ character password, and an eligible role.' });
      }
      if (role === 'parent' && !wardId) return res.status(400).json({ error: 'Parents must provide the student ID for the ward they are requesting access to.' });
      if (role === 'teacher' && !subjects.length) return res.status(400).json({ error: 'Teachers must list at least one subject for review.' });
      if (sql.prepare('SELECT id FROM users WHERE email = ?').get(email)) return res.status(409).json({ error: 'This email already has an account. Sign in or contact the school administrator.' });
      const pending = sql.prepare("SELECT id FROM access_requests WHERE email = ? AND status = 'pending'").get(email);
      if (pending) return res.status(409).json({ error: 'A join request for this email is already awaiting review.' });
      const passwordHash = await bcrypt.hash(password, 12);
      const result = sql.prepare(`INSERT INTO access_requests
        (full_name,email,requested_role,requested_ward_id,requested_subjects,message,password_hash)
        VALUES (?,?,?,?,?,?,?)`).run(fullName, email, role, role === 'parent' ? wardId : null, JSON.stringify(subjects), message, passwordHash);
      audit(req, 'access_request.created', 'access_request', result.lastInsertRowid, `Requested role: ${role}.`, { id: null, email });
      publish('access_request', { id: result.lastInsertRowid, status: 'pending' });
      res.status(201).json({ ok: true, message: 'Your join request has been sent to the school administrator for review.' });
    } catch (error) { next(error); }
  });

  router.get('/access-requests', requireAuth, requireRole('admin', 'principal'), (req, res) => {
    const requests = sql.prepare(`SELECT id,created_at,full_name,email,requested_role,requested_ward_id,requested_subjects,message,status
      FROM access_requests ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 200`).all();
    res.json(requests.map((request) => ({ ...request, requested_subjects: JSON.parse(request.requested_subjects || '[]') })));
  });

  router.post('/access-requests/:id/decision', requireAuth, requireRole('admin', 'principal'), (req, res, next) => {
    try {
      const requestId = Number(req.params.id);
      if (!Number.isSafeInteger(requestId) || requestId < 1) return res.status(400).json({ error: 'Invalid request ID.' });
      const request = sql.prepare("SELECT * FROM access_requests WHERE id = ? AND status = 'pending'").get(requestId);
      if (!request) return res.status(404).json({ error: 'Pending join request not found.' });
      const decision = req.body?.decision;
      if (decision === 'reject') {
        sql.prepare("UPDATE access_requests SET status='rejected', password_hash=NULL, reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'), reviewed_by=? WHERE id=? AND status='pending'").run(req.session.user.id, requestId);
        audit(req, 'access_request.rejected', 'access_request', requestId, `Request from ${request.email} rejected.`);
        publish('access_request', { id: requestId, status: 'rejected' });
        return res.json({ ok: true, status: 'rejected' });
      }
      if (decision !== 'approve') return res.status(400).json({ error: 'Decision must be approve or reject.' });

      const role = String(req.body?.role || request.requested_role);
      if (!ASSIGNABLE_ROLES.has(role)) return res.status(400).json({ error: 'Choose an eligible non-administrator role.' });
      const wardId = String(req.body?.ward_id || '').trim();
      const subjects = [...new Set((Array.isArray(req.body?.subjects) ? req.body.subjects : []).map((value) => String(value).trim()).filter(Boolean))].slice(0, 10);
      if (role === 'parent' && (!wardId || !sql.prepare('SELECT id FROM students WHERE id = ?').get(wardId))) return res.status(400).json({ error: 'Choose a valid student record to link as the parent ward.' });
      if (role === 'teacher' && !subjects.length) return res.status(400).json({ error: 'Assign at least one subject to the teacher.' });
      if (!request.password_hash) return res.status(409).json({ error: 'This request has no pending credential. Ask the applicant to submit a new request.' });

      const createApprovedAccount = sql.transaction(() => {
        const existing = sql.prepare('SELECT id FROM users WHERE email = ?').get(request.email);
        if (existing) throw Object.assign(new Error('This email already has an account.'), { code: 'ACCOUNT_EXISTS' });
        const userResult = sql.prepare(`INSERT INTO users (email,password_hash,password,role,display_name,is_active)
          VALUES (?,?,NULL,?,?,1)`).run(request.email, request.password_hash, role, request.full_name);
        const userId = Number(userResult.lastInsertRowid);
        const assign = sql.prepare('INSERT INTO user_assignments (user_id,assignment_type,assignment_value) VALUES (?,?,?)');
        if (role === 'parent') assign.run(userId, 'ward', wardId);
        if (role === 'teacher') {
          const insertSubject = sql.prepare('INSERT INTO subjects (name) VALUES (?) ON CONFLICT(name) DO NOTHING');
          for (const subject of subjects) {
            insertSubject.run(subject);
            assign.run(userId, 'subject', subject);
          }
        }
        sql.prepare("UPDATE access_requests SET status='approved',password_hash=NULL,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),reviewed_by=?,user_id=? WHERE id=? AND status='pending'")
          .run(req.session.user.id, userId, requestId);
        return userId;
      });
      let userId;
      try { userId = createApprovedAccount(); }
      catch (error) {
        if (error.code === 'ACCOUNT_EXISTS') return res.status(409).json({ error: error.message });
        throw error;
      }
      audit(req, 'access_request.approved', 'access_request', requestId, `Approved ${request.email} as ${role}; approved associations: ${role === 'parent' ? `ward ${wardId}` : role === 'teacher' ? subjects.join(', ') : 'none'}.`);
      publish('access_request', { id: requestId, status: 'approved' });
      res.json({ ok: true, status: 'approved', user_id: userId });
    } catch (error) { next(error); }
  });

  router.get('/my-assignments', requireAuth, (req, res) => {
    const assignments = sql.prepare('SELECT assignment_type,assignment_value FROM user_assignments WHERE user_id = ? ORDER BY assignment_type,assignment_value').all(req.session.user.id);
    res.json(assignments);
  });
  return router;
};
