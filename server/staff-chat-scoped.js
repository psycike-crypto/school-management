const express = require('express');

module.exports = function staffChatRoutes({ db, requireAuth, audit, publish }) {
  const router = express.Router();
  const sql = db.db;
  const { STAFF, requireAnyRole } = require('./role-scoping');

  sql.exec(`
    CREATE TABLE IF NOT EXISTS staff_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      author_id INTEGER NOT NULL,
      topic TEXT NOT NOT NULL CHECK(topic IN ('update','student_review','college_trend')),
      content TEXT NOT NULL,
      student_id TEXT,
      deleted_at TEXT,
      deleted_by INTEGER,
      FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
    );
  `);

  const requireStaff=requireAnyRole(...STAFF);

  router.get('/staff-chat/messages',requireAuth,requireStaff,(req,res)=>{
    const parsed=Number.parseInt(req.query.after_id,10);
    const afterId=Number.isSafeInteger(parsed)&&parsed>0?parsed:0;
    const where=afterId?'WHERE m.id > ?':'';
    const params=afterId?[afterId]:[];
    const messages=sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,u.display_name AS author,u.role AS author_role
      FROM staff_messages m JOIN users u ON u.id=m.author_id
      ${where} AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 100`).all(...params).reverse();
    res.set('Cache-Control','no-store').json(messages);
  });

  router.post('/staff-chat/messages',requireAuth,requireStaff,(req,res)=>{
    const topic=String(req.body?.topic||'').trim();
    const content=String(req.body?.content||'').trim();
    const studentId=String(req.body?.student_id||'').trim();
    if(!['update','student_review','college_trend'].includes(topic))return res.status(400).json({error:'Choose a valid staff chat topic.'});
    if(!content||content.length>3000)return res.status(400).json({error:'Message must contain 1–3000 characters.'});
    if(topic==='update'&&!['admin','principal'].includes(req.session.user.role))return res.status(403).json({error:'Only administrators and the principal can send staff-wide updates.'});

    if(studentId){
      const role=req.session.user.role;
      let allowed=['admin','principal','academics','dean'].includes(role);
      if(role==='teacher'){
        // Teachers may discuss a student only if the student is in their assigned subject scope.
        // The subjects table is separate from student records, so require an explicit linkage in the future.
        allowed=false;
      }
      if(!allowed||!db.getStudentById(studentId))return res.status(403).json({error:'You do not have permission to reference this student.'});
    }

    const result=sql.prepare('INSERT INTO staff_messages(author_id,topic,content,student_id) VALUES (?,?,?,?)')
      .run(req.session.user.id,topic,content,studentId||null);
    const message=sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,u.display_name AS author,u.role AS author_role
      FROM staff_messages m JOIN users u ON u.id=m.author_id WHERE m.id=?`).get(result.lastInsertRowid);
    audit(req,`staff_chat.${topic}`,'staff_message',message.id,studentId?`Student record ${studentId}.`:'Staff room message.');
    publish('staff_chat',{id:message.id});
    res.status(201).json(message);
  });

  router.delete('/staff-chat/messages/:id',requireAuth,requireStaff,(req,res)=>{
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid message ID.'});
    const message=sql.prepare('SELECT id,author_id FROM staff_messages WHERE id=? AND deleted_at IS NULL').get(id);
    if(!message)return res.status(404).json({error:'Message not found.'});
    if(message.author_id!==req.session.user.id&&!['admin','principal'].includes(req.session.user.role))return res.status(403).json({error:'You may delete only your own message.'});
    sql.prepare("UPDATE staff_messages SET deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),deleted_by=? WHERE id=?").run(req.session.user.id,id);
    audit(req,'staff_chat.deleted','staff_message',id,'Staff message deleted.');
    res.status(204).end();
  });

  return router;
};
