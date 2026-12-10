const express = require('express');

const STAFF_ROLES = new Set(['admin','principal','vpadmin','academics','dean','bursar','hostel','teacher']);
const TOPICS = new Set(['update','student_review','college_trend']);
const ADMIN_ROLES = new Set(['admin','principal']);
const DAY_MS = 24 * 60 * 60 * 1000;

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
      deleted_at TEXT,
      deleted_by INTEGER,
      moderation_reason TEXT,
      FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS staff_messages_id_idx ON staff_messages(id DESC);
    CREATE INDEX IF NOT EXISTS staff_messages_retention_idx ON staff_messages(created_at);
    CREATE TABLE IF NOT EXISTS staff_chat_moderators (
      user_id INTEGER PRIMARY KEY,
      granted_by INTEGER NOT NULL,
      granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY(granted_by) REFERENCES users(id) ON DELETE RESTRICT
    );
  `);

  // Existing installs may have the original chat table and migration 003 only
  // adds deleted_at/deleted_by. Keep this route safe during a rolling upgrade.
  const messageColumns = new Set(sql.prepare('PRAGMA table_info(staff_messages)').all().map((column) => column.name));
  if (!messageColumns.has('deleted_at')) sql.exec('ALTER TABLE staff_messages ADD COLUMN deleted_at TEXT');
  if (!messageColumns.has('deleted_by')) sql.exec('ALTER TABLE staff_messages ADD COLUMN deleted_by INTEGER');
  if (!messageColumns.has('moderation_reason')) sql.exec('ALTER TABLE staff_messages ADD COLUMN moderation_reason TEXT');

  const configuredDays = Number.parseInt(process.env.STAFF_CHAT_RETENTION_DAYS || '365', 10);
  const retentionDays = Number.isSafeInteger(configuredDays) && configuredDays >= 30 && configuredDays <= 3650 ? configuredDays : 365;

  function purgeExpiredMessages() {
    const cutoff = new Date(Date.now() - retentionDays * DAY_MS).toISOString();
    const result = sql.prepare('DELETE FROM staff_messages WHERE created_at < ?').run(cutoff);
    if (result.changes) audit(null, 'staff_chat.retention_purge', 'staff_message', null, `${result.changes} message(s) removed after ${retentionDays} days.`);
    return result.changes;
  }

  // Run once at startup and daily; unref prevents this timer keeping Node alive.
  try { purgeExpiredMessages(); } catch (error) { console.error('Staff chat retention cleanup failed:', error); }
  const retentionTimer = setInterval(() => {
    try { purgeExpiredMessages(); } catch (error) { console.error('Staff chat retention cleanup failed:', error); }
  }, DAY_MS);
  retentionTimer.unref?.();

  function requireStaff(req,res,next) {
    if (!STAFF_ROLES.has(req.session.user?.role)) return res.status(403).json({error:'Staff accounts only. Parent accounts cannot access the staff room.'});
    next();
  }
  function isModerator(req) {
    return ADMIN_ROLES.has(req.session.user?.role) || Boolean(sql.prepare('SELECT 1 FROM staff_chat_moderators WHERE user_id=?').get(req.session.user.id));
  }
  function requireModerator(req,res,next) {
    if (!isModerator(req)) return res.status(403).json({error:'Chat moderator permission is required.'});
    next();
  }
  function messageSelect(where, params) {
    return sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,m.deleted_at,m.deleted_by,m.moderation_reason,u.display_name AS author,u.role AS author_role
      FROM staff_messages m JOIN users u ON u.id=m.author_id ${where} ORDER BY m.id DESC LIMIT 100`).all(...params).reverse();
  }

  router.get('/staff-chat/messages',requireAuth,requireStaff,(req,res)=>{
    const parsed=Number.parseInt(req.query.after_id,10);
    const afterId=Number.isSafeInteger(parsed)&&parsed>0?parsed:0;
    const includeRemoved=req.query.include_removed==='true'&&isModerator(req);
    const conditions=[];const params=[];
    if(afterId){conditions.push('m.id > ?');params.push(afterId);}
    if(!includeRemoved)conditions.push('m.deleted_at IS NULL');
    const where=conditions.length?`WHERE ${conditions.join(' AND ')}`:'';
    const messages=messageSelect(where,params);
    res.set('Cache-Control','no-store').json(messages);
  });

  router.post('/staff-chat/messages',requireAuth,requireStaff,(req,res)=>{
    const topic=String(req.body?.topic||'').trim();
    const content=String(req.body?.content||'').trim();
    const studentId=String(req.body?.student_id||'').trim();
    if(!TOPICS.has(topic))return res.status(400).json({error:'Choose an update, student review, or college trend.'});
    if(!content||content.length>3000)return res.status(400).json({error:'Message must contain 1–3000 characters.'});
    if(topic==='update'&&!ADMIN_ROLES.has(req.session.user.role))return res.status(403).json({error:'Only administrators and the principal can send staff-wide updates.'});
    if(studentId&&(studentId.length>40||!db.getStudentById(studentId)))return res.status(400).json({error:'Student ID was not found. Leave it blank for a general discussion.'});
    const result=sql.prepare('INSERT INTO staff_messages(author_id,topic,content,student_id) VALUES (?,?,?,?)').run(req.session.user.id,topic,content,studentId||null);
    const message=sql.prepare(`SELECT m.id,m.created_at,m.topic,m.content,m.student_id,m.deleted_at,u.display_name AS author,u.role AS author_role
      FROM staff_messages m JOIN users u ON u.id=m.author_id WHERE m.id=?`).get(result.lastInsertRowid);
    audit(req,`staff_chat.${topic}`,'staff_message',message.id,studentId?`Student record ${studentId}.`:'Staff room message.');
    publish('staff_chat',{id:message.id});
    res.status(201).json(message);
  });

  // Admins/principal manage moderator grants. Only active staff accounts can be granted.
  router.get('/staff-chat/moderators',requireAuth,(req,res,next)=>{
    if(!ADMIN_ROLES.has(req.session.user.role))return res.status(403).json({error:'Administrator permission is required.'});
    next();
  },(req,res)=>{
    res.json(sql.prepare(`SELECT u.id,u.email,u.display_name,u.role,m.granted_at,grantor.display_name AS granted_by
      FROM staff_chat_moderators m JOIN users u ON u.id=m.user_id JOIN users grantor ON grantor.id=m.granted_by ORDER BY u.display_name`).all());
  });

  router.put('/staff-chat/moderators/:userId',requireAuth,(req,res,next)=>{
    if(!ADMIN_ROLES.has(req.session.user.role))return res.status(403).json({error:'Administrator permission is required.'});
    next();
  },(req,res)=>{
    const userId=Number(req.params.userId);
    if(!Number.isSafeInteger(userId)||userId<1)return res.status(400).json({error:'Invalid user ID.'});
    const user=sql.prepare('SELECT id,email,display_name,role,is_active FROM users WHERE id=?').get(userId);
    if(!user||user.is_active!==1||!STAFF_ROLES.has(user.role))return res.status(400).json({error:'Choose an active staff account.'});
    sql.prepare('INSERT INTO staff_chat_moderators(user_id,granted_by) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET granted_by=excluded.granted_by,granted_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')').run(userId,req.session.user.id);
    audit(req,'staff_chat.moderator_granted','user',userId,`Chat moderator permission granted to ${user.email}.`);
    res.json({ok:true,user_id:userId});
  });

  router.delete('/staff-chat/moderators/:userId',requireAuth,(req,res,next)=>{
    if(!ADMIN_ROLES.has(req.session.user.role))return res.status(403).json({error:'Administrator permission is required.'});
    next();
  },(req,res)=>{
    const userId=Number(req.params.userId);
    if(!Number.isSafeInteger(userId)||userId<1)return res.status(400).json({error:'Invalid user ID.'});
    const result=sql.prepare('DELETE FROM staff_chat_moderators WHERE user_id=?').run(userId);
    if(!result.changes)return res.status(404).json({error:'Moderator grant not found.'});
    audit(req,'staff_chat.moderator_revoked','user',userId,'Chat moderator permission revoked.');
    res.status(204).end();
  });

  router.delete('/staff-chat/messages/:id',requireAuth,requireStaff,(req,res)=>{
    const id=Number(req.params.id);
    if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid message ID.'});
    const message=sql.prepare('SELECT id,author_id,deleted_at FROM staff_messages WHERE id=?').get(id);
    if(!message||message.deleted_at)return res.status(404).json({error:'Message not found.'});
    if(message.author_id!==req.session.user.id&&!isModerator(req))return res.status(403).json({error:'You may remove only your own messages.'});
    const reason=String(req.body?.reason||'').trim().slice(0,500);
    if(message.author_id!==req.session.user.id&&!reason)return res.status(400).json({error:'A moderation reason is required.'});
    sql.prepare("UPDATE staff_messages SET content='[removed]',deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),deleted_by=?,moderation_reason=? WHERE id=? AND deleted_at IS NULL")
      .run(req.session.user.id,reason||'Removed by author.',id);
    audit(req,isModerator(req)?'staff_chat.moderated':'staff_chat.message_removed','staff_message',id,reason||'Removed by author.');
    publish('staff_chat',{id,removed:true});
    res.status(204).end();
  });

  router.get('/staff-chat/retention',requireAuth,requireModerator,(req,res)=>res.json({retention_days:retentionDays,policy:'Messages older than the configured period are permanently deleted daily.'}));
  return router;
};
