const state = { user: null, csrf: null, students: [], logbook: [], audit: [], stream: null };
const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(options.method)) headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  if (response.status === 401) { signedOut(); throw new Error('Your session expired. Please sign in again.'); }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || 'Request failed.');
  }
  return response.status === 204 ? null : response.json();
}
async function getCsrf() { const data = await api('/api/auth/csrf'); state.csrf = data.csrfToken; }
function toast(message) { $('toast').textContent = message; $('toast').style.display = 'block'; setTimeout(() => { $('toast').style.display = 'none'; }, 3000); }
function canAudit() { return ['admin', 'principal'].includes(state.user?.role); }
function signedOut() {
  state.user = null; state.csrf = null;
  if (state.stream) state.stream.close();
  state.stream = null;
  $('app').classList.remove('open'); $('loginScreen').style.display = 'grid';
  $('loginForm').reset();
}
async function login(event) {
  event.preventDefault(); $('loginError').textContent = '';
  try {
    await getCsrf();
    const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: $('email').value, password: $('password').value }) });
    state.user = result.user; state.csrf = result.csrfToken;
    await enterApp();
  } catch (error) { $('loginError').textContent = error.message; }
}
async function enterApp() {
  $('loginScreen').style.display = 'none'; $('app').classList.add('open');
  $('whoName').textContent = state.user.name; $('whoRole').textContent = state.user.role;
  $('auditNav').hidden = !canAudit();
  $('nav').querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => showView(button.dataset.view)));
  $('logoutButton').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {} signedOut(); };
  await Promise.all([loadStudents(), loadLogbook()]);
  showView('dashboard');
  connectActivity();
}
async function loadStudents() { state.students = await api('/api/students'); }
async function loadLogbook() { state.logbook = await api('/api/logbook'); }
function showView(view) {
  if (view === 'audit' && !canAudit()) view = 'dashboard';
  const titles = { dashboard: 'Dashboard', students: 'Student registry', logbook: 'School logbook', audit: 'Live audit trail' };
  $('pageTitle').textContent = titles[view] || titles.dashboard;
  $('nav').querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  if (view === 'students') renderStudents();
  else if (view === 'logbook') renderLogbook();
  else if (view === 'audit' && canAudit()) renderAudit();
  else renderDashboard();
}
function renderDashboard() {
  const paid = state.students.filter((student) => student.fee_status === 'Paid').length;
  const avg = state.students.length ? Math.round(state.students.reduce((sum, student) => sum + Number(student.attendance || 0), 0) / state.students.length) : 0;
  $('view').innerHTML = `<div class="notice"><strong>Secure session active.</strong> Changes and sign-in events are recorded in the audit trail.</div>
    <div class="kpis"><div class="kpi"><span>Students</span><b>${state.students.length}</b><em>Records on roll</em></div><div class="kpi"><span>Fees marked paid</span><b>${paid}</b><em>Student records</em></div><div class="kpi"><span>Attendance</span><b>${avg}%</b><em>Average recorded</em></div><div class="kpi"><span>Logbook entries</span><b>${state.logbook.length}</b><em>Recent entries</em></div></div>
    <div class="card"><h3>Workspace</h3><p>Use the student registry for permitted student administration and the logbook to record day-to-day school events. ${canAudit() ? 'The live audit trail is available to administrators.' : ''}</p></div>`;
}
function renderStudents() {
  $('view').innerHTML = `<div class="toolbar">${['admin','principal','dean'].includes(state.user.role) ? '<button class="btn btn-navy btn-sm" id="addStudent">Add student</button>' : ''}</div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Class</th><th>House</th><th>Fees</th><th>Attendance</th></tr></thead><tbody>${state.students.map((s) => `<tr><td>${escapeHtml(s.id)}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.class_name || '—')}</td><td>${escapeHtml(s.house || '—')}</td><td>${escapeHtml(s.fee_status || 'Due')}</td><td>${escapeHtml(s.attendance || 0)}%</td></tr>`).join('') || '<tr><td colspan="6">No student records.</td></tr>'}</tbody></table></div></div>`;
  if ($('addStudent')) $('addStudent').onclick = openStudentForm;
}
function openStudentForm() {
  $('view').insertAdjacentHTML('afterbegin', `<form class="card" id="studentForm"><h3>Add student</h3><div class="row"><input name="id" placeholder="Student ID" required maxlength="40"><input name="name" placeholder="Full name" required maxlength="120"><input name="class_name" placeholder="Class"><input name="house" placeholder="House"><select name="fee_status"><option>Due</option><option>Part</option><option>Paid</option></select><input name="attendance" type="number" min="0" max="100" value="0"><input name="state" placeholder="State"><input name="status" value="Boarding" placeholder="Status"><input name="jamb_score" placeholder="JAMB score"><input name="notes" placeholder="Notes"></div><button class="btn btn-navy" type="submit">Save student</button></form>`);
  $('studentForm').onsubmit = async (event) => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); values.attendance = Number(values.attendance); try { await api('/api/students', { method: 'POST', body: JSON.stringify(values) }); await loadStudents(); showView('students'); toast('Student saved and audited.'); } catch (error) { toast(error.message); } };
}
function renderLogbook() {
  $('view').innerHTML = `<form class="card" id="logbookForm"><h3>New logbook entry</h3><div class="row"><select name="category" required><option value="">Choose category</option><option>General</option><option>Academic</option><option>Attendance</option><option>Student welfare</option><option>Facilities</option><option>Incident</option><option>Administration</option></select><input name="subject" placeholder="Subject" required maxlength="160"></div><label for="entryBody">Entry</label><textarea id="entryBody" name="body" rows="5" maxlength="5000" required></textarea><button class="btn btn-navy" type="submit">Record entry</button></form><div id="logEntries">${logEntriesHtml()}</div>`;
  $('logbookForm').onsubmit = async (event) => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); try { await api('/api/logbook', { method: 'POST', body: JSON.stringify(values) }); await loadLogbook(); renderLogbook(); toast('Logbook entry recorded.'); } catch (error) { toast(error.message); } };
}
function logEntriesHtml() { return state.logbook.map((item) => `<article class="card"><div class="meta">${escapeHtml(item.category)} · ${escapeHtml(new Date(item.created_at).toLocaleString())} · ${escapeHtml(item.author)}</div><h3>${escapeHtml(item.subject)}</h3><p class="log-body">${escapeHtml(item.body)}</p></article>`).join('') || '<div class="card">No logbook entries yet.</div>'; }
function auditHtml(items) { return items.map((item) => `<tr><td>${escapeHtml(new Date(item.occurred_at).toLocaleString())}</td><td>${escapeHtml(item.actor_email || 'System')}</td><td>${escapeHtml(item.action)}</td><td>${escapeHtml(item.resource)}${item.resource_id ? ` · ${escapeHtml(item.resource_id)}` : ''}</td><td>${escapeHtml(item.details || '')}</td></tr>`).join(''); }
function renderAudit() { $('view').innerHTML = `<div class="notice"><strong>Live, append-only event feed.</strong> New events appear as they happen while this page is open.</div><div class="card table-wrap"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Record</th><th>Details</th></tr></thead><tbody id="auditRows">${auditHtml(state.audit)}</tbody></table></div>`; }
async function connectActivity() {
  if (state.stream) state.stream.close();
  state.stream = new EventSource('/api/activity/stream');
  state.stream.onopen = () => { $('connectionStatus').textContent = 'Live'; $('connectionStatus').className = 'tag ok'; };
  state.stream.onerror = () => { $('connectionStatus').textContent = 'Reconnecting…'; $('connectionStatus').className = 'tag due'; };
  state.stream.addEventListener('audit', async (event) => {
    if (!canAudit()) return;
    const item = JSON.parse(event.data); state.audit.unshift(item); state.audit = state.audit.slice(0, 100);
    if ($('pageTitle').textContent === 'Live audit trail' && $('auditRows')) $('auditRows').innerHTML = auditHtml(state.audit);
  });
  state.stream.addEventListener('logbook', async () => {
    await loadLogbook();
    if ($('pageTitle').textContent === 'School logbook') $('logEntries').innerHTML = logEntriesHtml();
  });
}
async function init() {
  $('loginForm').addEventListener('submit', login);
  try {
    const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!response.ok) return;
    const { user } = await response.json(); state.user = user;
    await getCsrf();
    if (canAudit()) state.audit = await api('/api/audit');
    await enterApp();
  } catch (error) { console.error(error); }
}
document.addEventListener('DOMContentLoaded', init);
