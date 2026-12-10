const state = { user: null, csrf: null, students: [], logbook: [], audit: [], requests: [], assignments: [], stream: null };
const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const isAdmin = () => ['admin', 'principal'].includes(state.user?.role);

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(options.method)) headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin' });
  if (response.status === 401 && state.user) { signedOut(); throw new Error('Your session expired. Please sign in again.'); }
  if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'Request failed.'); }
  return response.status === 204 ? null : response.json();
}
async function getCsrf() { state.csrf = (await api('/api/auth/csrf')).csrfToken; }
function toast(message) { $('toast').textContent = message; $('toast').style.display = 'block'; setTimeout(() => { $('toast').style.display = 'none'; }, 3000); }
function signedOut() { state.user = null; state.csrf = null; if (state.stream) state.stream.close(); state.stream = null; $('app').classList.remove('open'); $('loginScreen').style.display = 'grid'; $('loginForm').reset(); }
function switchAuthForm(showRequest) { $('loginForm').hidden = showRequest; $('requestForm').hidden = !showRequest; if (showRequest) $('requestForm').querySelector('[name="full_name"]').focus(); else $('email').focus(); }
async function login(event) {
  event.preventDefault(); $('loginError').textContent = '';
  try { await getCsrf(); const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: $('email').value, password: $('password').value }) }); state.user = result.user; state.csrf = result.csrfToken; await enterApp(); }
  catch (error) { $('loginError').textContent = error.message; }
}
async function submitJoinRequest(event) {
  event.preventDefault(); $('requestError').textContent = '';
  const form = event.currentTarget; const values = Object.fromEntries(new FormData(form));
  try { await getCsrf(); const result = await api('/api/access-requests', { method: 'POST', body: JSON.stringify(values) }); form.reset(); $('requestRole').dispatchEvent(new Event('change')); switchAuthForm(false); $('loginError').textContent = result.message; }
  catch (error) { $('requestError').textContent = error.message; }
}
async function enterApp() {
  $('loginScreen').style.display = 'none'; $('app').classList.add('open'); $('whoName').textContent = state.user.name; $('whoRole').textContent = state.user.role;
  $('auditNav').hidden = !isAdmin(); $('requestsNav').hidden = !isAdmin();
  $('nav').querySelectorAll('[data-view]').forEach((button) => { button.onclick = () => showView(button.dataset.view); });
  $('logoutButton').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {} signedOut(); };
  try { state.students = await api('/api/students'); } catch { state.students = []; }
  try { state.logbook = await api('/api/logbook'); } catch { state.logbook = []; }
  try { state.assignments = await api('/api/my-assignments'); } catch { state.assignments = []; }
  if (isAdmin()) { try { state.audit = await api('/api/audit'); state.requests = await api('/api/access-requests'); } catch (error) { toast(error.message); } }
  showView('dashboard'); connectActivity();
}
function showView(view) {
  if (view === 'audit' && !isAdmin()) view = 'dashboard';
  if (view === 'requests' && !isAdmin()) view = 'dashboard';
  if (view === 'students' && !['admin','principal','dean','academics','parent'].includes(state.user.role)) view = 'dashboard';
  const titles = { dashboard: 'Dashboard', students: 'Student registry', logbook: 'School logbook', audit: 'Live audit trail', requests: 'Join requests' };
  $('pageTitle').textContent = titles[view] || titles.dashboard;
  $('nav').querySelectorAll('[data-view]').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  if (view === 'students') renderStudents(); else if (view === 'logbook') renderLogbook(); else if (view === 'audit') renderAudit(); else if (view === 'requests') renderRequests(); else renderDashboard();
}
function renderDashboard() {
  const links = state.assignments.length ? `<div class="card"><h3>Your approved access links</h3><ul>${state.assignments.map((item) => `<li><strong>${escapeHtml(item.assignment_type === 'ward' ? 'Linked ward' : 'Assigned subject')}:</strong> ${escapeHtml(item.assignment_value)}</li>`).join('')}</ul></div>` : '';
  const adminPanel = isAdmin() ? `<div class="card"><h3>Access administration</h3><p>${state.requests.filter((item) => item.status === 'pending').length} join request(s) awaiting review.</p><button class="btn btn-navy" id="reviewRequests">Review join requests</button></div>` : '';
  $('view').innerHTML = `<div class="notice"><strong>Secure session active.</strong> Account access is approved and scoped by the school administrator.</div><div class="kpis"><div class="kpi"><span>Students visible to you</span><b>${state.students.length}</b><em>Based on your role and assignments</em></div><div class="kpi"><span>Logbook entries</span><b>${state.logbook.length}</b><em>Recent school records</em></div></div>${links}${adminPanel}`;
  if ($('reviewRequests')) $('reviewRequests').onclick = () => showView('requests');
}
function renderStudents() {
  const canEdit = ['admin','principal','dean'].includes(state.user.role);
  $('view').innerHTML = `<div class="toolbar">${canEdit ? '<button class="btn btn-navy btn-sm" id="addStudent">Add student</button>' : ''}</div><div class="card"><div class="table-wrap"><table><thead><tr><th>ID</th><th>Name</th><th>Class</th><th>House</th><th>Fees</th><th>Attendance</th></tr></thead><tbody>${state.students.map((s) => `<tr><td>${escapeHtml(s.id)}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.class_name || '—')}</td><td>${escapeHtml(s.house || '—')}</td><td>${escapeHtml(s.fee_status || 'Due')}</td><td>${escapeHtml(s.attendance || 0)}%</td></tr>`).join('') || '<tr><td colspan="6">No student records are linked to this account.</td></tr>'}</tbody></table></div></div>`;
  if ($('addStudent')) $('addStudent').onclick = openStudentForm;
}
function openStudentForm() {
  $('view').insertAdjacentHTML('afterbegin', `<form class="card" id="studentForm"><h3>Add student</h3><div class="row"><input name="id" placeholder="Student ID" required maxlength="40"><input name="name" placeholder="Full name" required maxlength="120"><input name="class_name" placeholder="Class"><input name="house" placeholder="House"><select name="fee_status"><option>Due</option><option>Part</option><option>Paid</option></select><input name="attendance" type="number" min="0" max="100" value="0"><input name="state" placeholder="State"><input name="status" value="Boarding" placeholder="Status"><input name="jamb_score" placeholder="JAMB score"><input name="notes" placeholder="Notes"></div><button class="btn btn-navy" type="submit">Save student</button></form>`);
  $('studentForm').onsubmit = async (event) => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); values.attendance = Number(values.attendance); try { await api('/api/students', { method: 'POST', body: JSON.stringify(values) }); state.students = await api('/api/students'); showView('students'); toast('Student saved and audited.'); } catch (error) { toast(error.message); } };
}
function renderLogbook() {
  $('view').innerHTML = `<form class="card" id="logbookForm"><h3>New logbook entry</h3><div class="row"><select name="category" required><option value="">Choose category</option><option>General</option><option>Academic</option><option>Attendance</option><option>Student welfare</option><option>Facilities</option><option>Incident</option><option>Administration</option></select><input name="subject" placeholder="Subject" required maxlength="160"></div><label for="entryBody">Entry</label><textarea id="entryBody" name="body" rows="5" maxlength="5000" required></textarea><button class="btn btn-navy" type="submit">Record entry</button></form><div id="logEntries">${logEntriesHtml()}</div>`;
  $('logbookForm').onsubmit = async (event) => { event.preventDefault(); const values = Object.fromEntries(new FormData(event.currentTarget)); try { await api('/api/logbook', { method: 'POST', body: JSON.stringify(values) }); state.logbook = await api('/api/logbook'); renderLogbook(); toast('Logbook entry recorded.'); } catch (error) { toast(error.message); } };
}
function logEntriesHtml() { return state.logbook.map((item) => `<article class="card"><div class="meta">${escapeHtml(item.category)} · ${escapeHtml(new Date(item.created_at).toLocaleString())} · ${escapeHtml(item.author)}</div><h3>${escapeHtml(item.subject)}</h3><p class="log-body">${escapeHtml(item.body)}</p></article>`).join('') || '<div class="card">No logbook entries yet.</div>'; }
function auditHtml(items) { return items.map((item) => `<tr><td>${escapeHtml(new Date(item.occurred_at).toLocaleString())}</td><td>${escapeHtml(item.actor_email || 'System')}</td><td>${escapeHtml(item.action)}</td><td>${escapeHtml(item.resource)}${item.resource_id ? ` · ${escapeHtml(item.resource_id)}` : ''}</td><td>${escapeHtml(item.details || '')}</td></tr>`).join(''); }
function renderAudit() { $('view').innerHTML = `<div class="notice"><strong>Live, append-only event feed.</strong> New events appear as they happen while this page is open.</div><div class="card table-wrap"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Record</th><th>Details</th></tr></thead><tbody id="auditRows">${auditHtml(state.audit)}</tbody></table></div>`; }
function renderRequests() {
  const pending = state.requests.filter((request) => request.status === 'pending');
  $('view').innerHTML = `<div class="notice"><strong>Review each request.</strong> Verify the person's identity and requested access. For parents, confirm the student ID. For teachers, set the exact subjects. Approval activates their submitted password.</div>${pending.map((request) => `<article class="card request-review" data-request-id="${request.id}"><div class="request-review-head"><div><h3>${escapeHtml(request.full_name)}</h3><p>${escapeHtml(request.email)} · Requested: ${escapeHtml(request.requested_role)}</p></div><span class="tag due">Pending</span></div><p>${escapeHtml(request.message || 'No additional details.')}</p><p class="request-proposal">${request.requested_role === 'parent' ? `Requested ward: ${escapeHtml(request.requested_ward_id || 'Not provided')}` : request.requested_role === 'teacher' ? `Requested subjects: ${escapeHtml(request.requested_subjects.join(', ') || 'Not provided')}` : 'No student or subject scope requested.'}</p><form class="review-form"><label>Approve role<select name="role"><option value="${escapeHtml(request.requested_role)}">${escapeHtml(request.requested_role)}</option>${['teacher','parent','academics','dean','vpadmin','bursar','hostel'].filter((role) => role !== request.requested_role).map((role) => `<option value="${role}">${role}</option>`).join('')}</select></label><label class="review-ward" ${request.requested_role === 'parent' ? '' : 'hidden'}>Approved ward student ID<input name="ward_id" value="${escapeHtml(request.requested_ward_id || '')}" maxlength="40"></label><label class="review-subjects" ${request.requested_role === 'teacher' ? '' : 'hidden'}>Approved subjects (comma separated)<input name="subjects" value="${escapeHtml(request.requested_subjects.join(', '))}" maxlength="500"></label><div class="request-actions"><button class="btn btn-navy" type="submit" name="decision" value="approve">Approve &amp; create account</button><button class="btn reject-button" type="button" data-action="reject">Reject request</button></div></form></article>`).join('') || '<div class="card">No join requests are awaiting review.</div>'}<h3>Previously reviewed</h3>${state.requests.filter((r) => r.status !== 'pending').slice(0, 30).map((r) => `<div class="card reviewed-row"><strong>${escapeHtml(r.full_name)}</strong> · ${escapeHtml(r.email)} <span class="tag ${r.status === 'approved' ? 'ok' : 'due'}">${escapeHtml(r.status)}</span></div>`).join('')}`;
  $('view').querySelectorAll('.request-review').forEach((card) => {
    const roleSelect = card.querySelector('[name="role"]');
    const syncFields = () => { card.querySelector('.review-ward').hidden = roleSelect.value !== 'parent'; card.querySelector('.review-subjects').hidden = roleSelect.value !== 'teacher'; };
    roleSelect.onchange = syncFields;
    card.querySelector('.review-form').onsubmit = async (event) => { event.preventDefault(); const form = new FormData(event.currentTarget); const role = form.get('role'); const payload = { decision: 'approve', role, ward_id: form.get('ward_id'), subjects: String(form.get('subjects') || '').split(',').map((item) => item.trim()).filter(Boolean) }; try { await api(`/api/access-requests/${card.dataset.requestId}/decision`, { method: 'POST', body: JSON.stringify(payload) }); state.requests = await api('/api/access-requests'); renderRequests(); toast('Request approved and account created.'); } catch (error) { toast(error.message); } };
    card.querySelector('[data-action="reject"]').onclick = async () => { if (!window.confirm('Reject this access request?')) return; try { await api(`/api/access-requests/${card.dataset.requestId}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'reject' }) }); state.requests = await api('/api/access-requests'); renderRequests(); toast('Request rejected.'); } catch (error) { toast(error.message); } };
  });
}
async function connectActivity() {
  if (state.stream) state.stream.close(); state.stream = new EventSource('/api/activity/stream');
  state.stream.onopen = () => { $('connectionStatus').textContent = 'Live'; $('connectionStatus').className = 'tag ok'; };
  state.stream.onerror = () => { $('connectionStatus').textContent = 'Reconnecting…'; $('connectionStatus').className = 'tag due'; };
  state.stream.addEventListener('audit', (event) => { if (!isAdmin()) return; state.audit.unshift(JSON.parse(event.data)); state.audit = state.audit.slice(0, 100); if ($('auditRows')) $('auditRows').innerHTML = auditHtml(state.audit); });
  state.stream.addEventListener('access_request', async () => { if (!isAdmin()) return; try { state.requests = await api('/api/access-requests'); if ($('pageTitle').textContent === 'Join requests') renderRequests(); } catch {} });
  state.stream.addEventListener('logbook', async () => { try { state.logbook = await api('/api/logbook'); if ($('pageTitle').textContent === 'School logbook') $('logEntries').innerHTML = logEntriesHtml(); } catch {} });
}
function init() {
  $('loginForm').addEventListener('submit', login); $('requestForm').addEventListener('submit', submitJoinRequest);
  $('showRequest').onclick = () => switchAuthForm(true); $('showLogin').onclick = () => switchAuthForm(false);
  $('forgotPassword').onclick = () => { $('loginError').textContent = 'Please contact your school administrator to reset your Vaatia Nexus password.'; };
  $('requestRole').addEventListener('change', () => { const role = $('requestRole').value; $('wardRequestField').hidden = role !== 'parent'; $('subjectRequestField').hidden = role !== 'teacher'; $('requestForm').elements.ward_id.required = role === 'parent'; $('requestForm').elements.subjects.required = role === 'teacher'; });
  fetch('/api/auth/me', { credentials: 'same-origin' }).then(async (response) => { if (!response.ok) return; state.user = (await response.json()).user; await getCsrf(); await enterApp(); }).catch((error) => console.error(error));
}
document.addEventListener('DOMContentLoaded', init);
