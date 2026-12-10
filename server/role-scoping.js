const ADMIN = new Set(['admin','principal']);
const STAFF = new Set(['admin','principal','vpadmin','academics','dean','bursar','hostel','teacher']);

function roleOf(req) { return req.session?.user?.role || ''; }
function isAdminRole(req) { return ADMIN.has(roleOf(req)); }
function requireAnyRole(...roles) {
  return (req,res,next) => roles.includes(roleOf(req)) ? next() : res.status(403).json({error:'You do not have permission for this action.'});
}

function canReadStudents(req) {
  const role=roleOf(req);
  return ADMIN.has(role)||['academics','dean','bursar','hostel','parent'].includes(role);
}

function listScopedStudents(db, req) {
  const role=roleOf(req);
  if (ADMIN.has(role)||['academics','dean'].includes(role)) return db.getStudents();
  if (role==='parent') {
    const wards=db.db.prepare("SELECT assignment_value FROM user_assignments WHERE user_id=? AND assignment_type='ward'").all(req.session.user.id);
    if(!wards.length)return [];
    const placeholders=wards.map(()=>'?').join(',');
    return db.db.prepare(`SELECT * FROM students WHERE id IN (${placeholders}) ORDER BY name`).all(...wards.map(row=>row.assignment_value));
  }
  if (role==='bursar') {
    return db.db.prepare("SELECT id,name,class_name,house,fee_status,status FROM students ORDER BY name").all();
  }
  if (role==='hostel') {
    return db.db.prepare("SELECT id,name,class_name,house,status,attendance FROM students ORDER BY name").all();
  }
  return [];
}

function getScopedStudent(db, req, id) {
  const role=roleOf(req);
  if (ADMIN.has(role)||['academics','dean'].includes(role)) return db.getStudentById(id);
  if (role==='parent') {
    const linked=db.db.prepare("SELECT 1 FROM user_assignments WHERE user_id=? AND assignment_type='ward' AND assignment_value=?").get(req.session.user.id,id);
    return linked?db.getStudentById(id):null;
  }
  if (role==='bursar') {
    return db.db.prepare("SELECT id,name,class_name,house,fee_status,status FROM students WHERE id=?").get(id)||null;
  }
  if (role==='hostel') {
    return db.db.prepare("SELECT id,name,class_name,house,status,attendance FROM students WHERE id=?").get(id)||null;
  }
  return null;
}

function canWriteStudent(req) { return ADMIN.has(roleOf(req))||roleOf(req)==='dean'; }
function canReadLogbook(req) { return STAFF.has(roleOf(req)); }
function canWriteLogbook(req) { return STAFF.has(roleOf(req)); }
function canReadVP(req) { return ADMIN.has(roleOf(req))||roleOf(req)==='vpadmin'; }
function canWriteVP(req) { return ADMIN.has(roleOf(req))||roleOf(req)==='vpadmin'; }

module.exports={ADMIN,STAFF,isAdminRole,requireAnyRole,canReadStudents,listScopedStudents,getScopedStudent,canWriteStudent,canReadLogbook,canWriteLogbook,canReadVP,canWriteVP};
