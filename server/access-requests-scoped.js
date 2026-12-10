const express=require('express');

module.exports=function accessRequestRoutes({db,requireAuth,requireRole,audit,publish}){
  const router=express.Router();
  const sql=db.db;
  const bcrypt=require('bcryptjs');
  const REQUESTABLE=new Set(['teacher','parent','bursar','hostel','academics','dean','vpadmin']);

  sql.exec(`CREATE TABLE IF NOT EXISTS access_requests (id INTEGER PRIMARY KEY AUTOINCREMENT,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),full_name TEXT NOT NULL,email TEXT NOT NULL,requested_role TEXT NOT NULL,requested_ward_id TEXT,requested_subjects TEXT,message TEXT,password_hash TEXT,status TEXT NOT NULL DEFAULT 'pending',reviewed_at TEXT,reviewed_by INTEGER,user_id INTEGER);`);

  router.post('/access-requests',async(req,res,next)=>{try{
    const fullName=String(req.body?.full_name||'').trim(),email=String(req.body?.email||'').trim().toLowerCase(),role=String(req.body?.role||'').trim(),password=String(req.body?.password||''),wardId=String(req.body?.ward_id||'').trim();
    const subjects=[...new Set((Array.isArray(req.body?.subjects)?req.body.subjects:String(req.body?.subjects||'').split(',')).map(v=>String(v).trim()).filter(Boolean))].slice(0,10);
    if(!fullName||fullName.length>100||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||!REQUESTABLE.has(role)||password.length<12||password.length>200)return res.status(400).json({error:'Provide valid account details and a password of at least 12 characters.'});
    if(role==='parent'&&!wardId)return res.status(400).json({error:'Parents must provide a valid ward student ID.'});
    if(role==='teacher'&&!subjects.length)return res.status(400).json({error:'Teachers must list at least one subject.'});
    if(sql.prepare('SELECT id FROM users WHERE email=?').get(email))return res.status(409).json({error:'This email already has an account.'});
    if(sql.prepare("SELECT id FROM access_requests WHERE email=? AND status='pending'").get(email))return res.status(409).json({error:'A join request for this email is already pending.'});
    const hash=await bcrypt.hash(password,12);
    const result=sql.prepare('INSERT INTO access_requests(full_name,email,requested_role,requested_ward_id,requested_subjects,message,password_hash) VALUES (?,?,?,?,?,?,?)').run(fullName,email,role,role==='parent'?wardId:null,JSON.stringify(subjects),String(req.body?.message||'').slice(0,1000),hash);
    audit(req,'access_request.created','access_request',result.lastInsertRowid,`Requested role: ${role}.`,{id:null,email});publish('access_request',{id:result.lastInsertRowid,status:'pending'});res.status(201).json({ok:true,message:'Your join request has been sent.'});
  }catch(error){next(error)}});

  router.get('/access-requests',requireAuth,requireRole('admin','principal'),(req,res)=>{const rows=sql.prepare("SELECT * FROM access_requests ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,id DESC").all();res.json(rows.map(r=>({...r,requested_subjects:JSON.parse(r.requested_subjects||'[]'),password_hash:undefined})));});

  router.post('/access-requests/:id/decision',requireAuth,requireRole('admin','principal'),(req,res,next)=>{try{
    const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({error:'Invalid request ID.'});
    const request=sql.prepare("SELECT * FROM access_requests WHERE id=? AND status='pending'").get(id);if(!request)return res.status(404).json({error:'Pending join request not found.'});
    if(req.body?.decision==='reject'){sql.prepare("UPDATE access_requests SET status='rejected',password_hash=NULL,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),reviewed_by=? WHERE id=?").run(req.session.user.id,id);audit(req,'access_request.rejected','access_request',id,`Rejected ${request.email}.`);publish('access_request',{id,status:'rejected'});return res.json({ok:true,status:'rejected'});}
    if(req.body?.decision!=='approve')return res.status(400).json({error:'Decision must be approve or reject.'});
    const role=String(req.body?.role||request.requested_role);if(!REQUESTABLE.has(role))return res.status(400).json({error:'Choose an eligible role.'});
    const wardId=String(req.body?.ward_id||request.requested_ward_id||'').trim();const subjects=[...new Set((Array.isArray(req.body?.subjects)?req.body.subjects:JSON.parse(request.requested_subjects||'[]')).map(v=>String(v).trim()).filter(Boolean))].slice(0,10);
    if(role==='parent'&&(!wardId||!sql.prepare('SELECT id FROM students WHERE id=?').get(wardId)))return res.status(400).json({error:'Choose a valid ward student.'});
    if(role==='teacher'&&!subjects.length)return res.status(400).json({error:'Assign at least one subject.'});
    const approve=sql.transaction(()=>{if(sql.prepare('SELECT id FROM users WHERE email=?').get(request.email))throw Object.assign(new Error('Email already has an account.'),{code:'ACCOUNT_EXISTS'});const account=sql.prepare('INSERT INTO users(email,password_hash,password,role,display_name,is_active) VALUES (?,?,\'\',?,?,1)').run(request.email,request.password_hash,role,request.full_name);const userId=account.lastInsertRowid;const insert=sql.prepare('INSERT INTO user_assignments(user_id,assignment_type,assignment_value) VALUES (?,?,?)');if(role==='parent')insert.run(userId,'ward',wardId);if(role==='teacher')for(const subject of subjects){sql.prepare('INSERT INTO subjects(name) VALUES (?) ON CONFLICT(name) DO NOTHING').run(subject);insert.run(userId,'subject',subject);}sql.prepare("UPDATE access_requests SET status='approved',password_hash=NULL,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),reviewed_by=?,user_id=? WHERE id=?").run(req.session.user.id,userId,id);return userId;});
    let userId;try{userId=approve()}catch(error){if(error.code==='ACCOUNT_EXISTS')return res.status(409).json({error:error.message});throw error;}audit(req,'access_request.approved','access_request',id,`Approved ${request.email} as ${role}.`);publish('access_request',{id,status:'approved'});res.json({ok:true,status:'approved',user_id:userId});
  }catch(error){next(error)}});

  router.get('/my-assignments',requireAuth,(req,res)=>res.json(sql.prepare('SELECT assignment_type,assignment_value FROM user_assignments WHERE user_id=? ORDER BY assignment_type,assignment_value').all(req.session.user.id)));
  router.use(require('./mfa')({db,requireAuth,audit}));
  router.use(require('./staff-chat-scoped')({db,requireAuth,audit,publish}));
  return router;
};
