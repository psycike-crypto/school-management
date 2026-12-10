/* Staff room: persistent, staff-only group messages with short-poll live updates. */
(() => {
  const staffRoles = new Set(['admin','principal','vpadmin','academics','dean','bursar','hostel','teacher']);
  const h = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  let csrf = null; let cursor = 0; let pollTimer = null; let currentUser = null; let messages = [];
  const $ = (id) => document.getElementById(id);
  async function getToken() { const response = await fetch('/api/auth/csrf',{credentials:'same-origin'}); if(!response.ok) throw new Error('Session expired. Sign in again.'); csrf=(await response.json()).csrfToken; }
  async function api(url, options={}) {
    if (options.method && options.method !== 'GET' && !csrf) await getToken();
    const headers={...(options.headers||{})}; if(options.body) headers['Content-Type']='application/json'; if(options.method && options.method !== 'GET') headers['X-CSRF-Token']=csrf;
    const response=await fetch(url,{...options,headers,credentials:'same-origin'});
    if(!response.ok){const body=await response.json().catch(()=>({})); throw new Error(body.error||'Unable to complete chat request.');}
    return response.json();
  }
  function ensureNav() {
    const nav=$('nav'); const role=($('whoRole')?.textContent||'').trim().toLowerCase();
    if(!nav || !staffRoles.has(role)) return;
    if(nav.querySelector('[data-staff-chat]')) return;
    const button=document.createElement('button'); button.type='button'; button.dataset.staffChat='true'; button.textContent='Staff room'; nav.append(button);
  }
  function render() {
    const view=$('view'); if(!view) return;
    $('pageTitle').textContent='Staff room';
    document.querySelectorAll('#nav button').forEach((button)=>button.classList.toggle('active',Boolean(button.dataset.staffChat)));
    view.innerHTML=`<div class="staff-chat-layout"><section class="card staff-chat-panel"><header class="staff-chat-header"><div><span class="staff-live-dot"></span><h3>Staff room</h3><p>Updates, student reviews, and college trends for authorized staff</p></div><span class="staff-only-tag">STAFF ONLY</span></header><div class="staff-chat-notice">Avoid posting sensitive student details. Use a student ID only when necessary and follow school privacy procedures.</div><div class="staff-chat-messages" id="staffChatMessages" aria-live="polite">${messages.map(messageHtml).join('')||'<div class="staff-chat-empty">No messages yet. Start the staff conversation.</div>'}</div><form id="staffChatForm" class="staff-chat-form"><div class="staff-chat-compose-row"><label class="staff-chat-topic">Topic<select name="topic" id="staffChatTopic"><option value="update">Staff-wide update</option><option value="student_review">Student review</option><option value="college_trend">College trend</option></select></label><label class="staff-chat-student" id="staffChatStudentWrap">Student ID (optional)<input name="student_id" maxlength="40" placeholder="Only if needed" /></label></div><label class="staff-chat-compose-label" for="staffChatContent">Message</label><textarea id="staffChatContent" name="content" rows="3" maxlength="3000" required placeholder="Share an update, a student review, or a trend for colleagues…"></textarea><div class="staff-chat-submit-row"><small id="staffChatHint">Updates can be sent by the Principal or an administrator.</small><button class="btn btn-navy" type="submit">Send to staff</button></div><p id="staffChatError" role="alert"></p></form></section></div>`;
    const topic=$('staffChatTopic');
    if(!['admin','principal'].includes(currentUser?.role)) { topic.querySelector('option[value="update"]').disabled=true; topic.value='student_review'; }
    $('staffChatForm').onsubmit=sendMessage;
    $('staffChatTopic').onchange=()=>{ $('staffChatStudentWrap').hidden=$('staffChatTopic').value==='college_trend'; };
    $('staffChatStudentWrap').hidden=topic.value==='college_trend';
    scrollBottom();
  }
  function messageHtml(message) {
    const topicLabels={update:'STAFF UPDATE',student_review:'STUDENT REVIEW',college_trend:'COLLEGE TREND'};
    const mine=message.author_id===currentUser?.id;
    return `<article class="staff-message ${mine?'staff-message-mine':''} topic-${h(message.topic)}"><div class="staff-message-meta"><strong>${h(message.author)}</strong><span>${h(message.author_role)}</span><time>${h(new Date(message.created_at).toLocaleString())}</time></div><div class="staff-message-topic">${h(topicLabels[message.topic]||message.topic)}${message.student_id?` · Student ${h(message.student_id)}`:''}</div><p>${h(message.content)}</p></article>`;
  }
  function scrollBottom(){ const box=$('staffChatMessages'); if(box) box.scrollTop=box.scrollHeight; }
  function append(items) {
    if(!items.length) return;
    const box=$('staffChatMessages');
    if(box){ const empty=box.querySelector('.staff-chat-empty'); if(empty) empty.remove(); box.insertAdjacentHTML('beforeend',items.map(messageHtml).join('')); scrollBottom(); }
    messages.push(...items); messages=messages.slice(-100); cursor=Math.max(cursor,...items.map((item)=>Number(item.id)||0));
  }
  async function fetchMessages(initial=false) {
    const items=await api(`/api/staff-chat/messages${initial?'':`?after_id=${cursor}`}`);
    if(initial){messages=items;cursor=items.reduce((max,item)=>Math.max(max,Number(item.id)||0),0);if($('pageTitle')?.textContent==='Staff room') render();}
    else append(items);
  }
  async function sendMessage(event) {
    event.preventDefault(); $('staffChatError').textContent='';
    const form=event.currentTarget; const values=Object.fromEntries(new FormData(form));
    try { const message=await api('/api/staff-chat/messages',{method:'POST',body:JSON.stringify(values)}); append([message]); form.elements.content.value=''; form.elements.student_id.value=''; }
    catch(error){$('staffChatError').textContent=error.message;}
  }
  function startPolling() { if(pollTimer) clearInterval(pollTimer); pollTimer=setInterval(()=>{if(document.visibilityState==='visible') fetchMessages().catch(()=>{});},4000); }
  document.addEventListener('click',(event)=>{
    const button=event.target.closest('[data-staff-chat]'); if(!button) return;
    event.preventDefault(); ensureNav(); render(); fetchMessages(true).catch((error)=>{const target=$('staffChatError');if(target)target.textContent=error.message;});
  });
  document.addEventListener('DOMContentLoaded', async ()=>{
    const app=$('app'); if(!app)return;
    const observer=new MutationObserver(()=>{ if(app.classList.contains('open')) { ensureNav(); currentUser={id:Number(app.dataset.userId)||null,role:($('whoRole')?.textContent||'').trim().toLowerCase()}; } });
    observer.observe(app,{attributes:true,attributeFilter:['class']});
    const auth=await fetch('/api/auth/me',{credentials:'same-origin'}).catch(()=>null);
    if(auth?.ok){const data=await auth.json();currentUser=data.user;}
    const whoObserver=new MutationObserver(()=>{const role=($('whoRole')?.textContent||'').trim().toLowerCase();if(staffRoles.has(role)){currentUser={...currentUser,role};ensureNav();fetchMessages(true).catch(()=>{});startPolling();}});
    if($('whoRole')) whoObserver.observe($('whoRole'),{childList:true,subtree:true,characterData:true});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible' && currentUser && staffRoles.has(currentUser.role))fetchMessages().catch(()=>{});});
  });
})();
