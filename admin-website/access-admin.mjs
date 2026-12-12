import {adminReady,adminFetch} from './admin-shell.mjs';
import {loadRequests, compareRequestTimes, requestJourney, requestTime, requestAge, requestTriage, followUpFilter} from './request-data.mjs';
import {createDataView,identity,badge,actionButton,el} from './workspace-ui.mjs';
import {invitationStatus} from './invitation-status.mjs';
import {requestDrawer} from './request-drawer.mjs';
const host=el('div');document.getElementById('inbox').before(host);
for(const id of ['inbox','customer-email-status','desk-status','invitation','confirm-action'])document.getElementById(id).hidden=true;
const open=requestDrawer(refresh);
const grid=createDataView(host,{
  title:'Requests',requestTools:true,followUp:followUpFilter('requests'),defaultSort:{key:'receivedAt',direction:-1},searchLabel:'Search requests by customer, email or organization',
  searchText:row=>[row.email,row.contactName,row.organization,row.plan,row.state,row.id].join(' '),
  views:[{id:'inbox',label:'Inbox',test:r=>!r.archivedAt},{id:'pending',label:'Needs review',test:r=>r.state==='requested'&&!r.archivedAt},{id:'approved',label:'Approved',test:r=>r.state==='approved'&&!r.archivedAt},{id:'customers',label:'Customers',test:r=>!r.archivedAt&&r.kind!=='development'},
    {id:'development',label:'Development',test:r=>!r.archivedAt&&r.kind==='development'},
    {id:'archived',label:'Archived',test:r=>Boolean(r.archivedAt)}],
  columns:[{key:'email',label:'Customer',render:r=>identity(r.contactName||r.email,r.contactName?r.email:r.organization||'Individual customer')},
    {key:'journey',label:'Journey',value:r=>requestJourney(r).label,render:r=>{const {label,tone}=requestJourney(r);return badge(label,tone);}},
    {key:'plan',label:'Plan',render:r=>badge(r.plan)},
    {key:'receivedAt',label:'Requested',compare:(a,b,direction)=>compareRequestTimes(a.receivedAt,b.receivedAt,direction),render:r=>{
      const cell = el('div', undefined, 'record-identity');
      cell.append(requestTime(r.receivedAt,{dateOnly:true}), el('small',requestAge(r.receivedAt)));
      return cell;
    }},
    {key:'maxUsers',label:'Users',render:r=>r.maxUsers??r.requestedSeats??'—'},
    {key:'emailState',label:'Invitation',render:r=>identity(invitationStatus(r).label, r.state === 'approved' && r.kind !== 'development'
      ? ({ accepted:'Submitted', queued:'Queued', bounced:'Bounced', sending:'Submitting', claimed:'Submitting',
        unknown:'Unconfirmed', unconfirmed:'Unconfirmed', limited:'Quota limit', suppressed:'Manual only', not_sent:'Not sent', expired:'Expired' })[r.emailState] || 'Delivery unknown' : '')}],
  onOpen:open,toolbarActions:[actionButton('Refresh',refresh),actionButton('Export',async()=>{const response=await adminFetch('/api/access-admin/requests');if(!response.ok)return;const url=URL.createObjectURL(await response.blob());const a=el('a');a.href=url;a.download='127vaults-access-requests.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);})]
});
const triage = el('section', undefined, 'request-triage');
triage.setAttribute('aria-label', 'Customer follow-ups');
triage.hidden = true;
host.before(triage);
let loadVersion = 0;
document.addEventListener('admin-session-ended', () => {
  loadVersion++;
  triage.replaceChildren();
  triage.hidden = true;
});

function renderTriage(data) {
  const { outstanding, queues } = requestTriage(data.requests);
  const title = el('h2', outstanding + (outstanding === 1 ? ' customer request' : ' customer requests') + ' to follow up');
  const message = data.emailDryRun
    ? 'Email simulation enabled. These counts do not confirm actual deliveries.'
    : 'Open a queue to review the oldest requests first. One request may need several checks.';
  const controls = el('div');
  for (const { key, label, count } of queues) {
    const button = actionButton(label + ' (' + count + ')', () => grid.showQueue('customers', key));
    button.disabled = !count;
    controls.append(button);
  }
  triage.replaceChildren(title, el('p', message), controls);
  triage.hidden = false;
}

async function refresh() {
  const ticket = ++loadVersion;
  try {
    const data = await loadRequests(adminFetch);
    if (ticket !== loadVersion) return;
    grid.setRows(data.requests, { emailDryRun: data.emailDryRun });
    renderTriage(data);
    host.querySelector('.workspace-error')?.remove();
    return data;
  } catch (error) {
    if (ticket !== loadVersion) return;
    triage.hidden = true;
    host.querySelector('.workspace-error')?.remove();
    host.prepend(el('p', error.message, 'workspace-error'));
  }
}
adminReady.then(async ready=>{if(!ready)return;const data=await refresh();const id=new URLSearchParams(location.search).get('request');const row=data?.requests.find(r=>r.id===id);if(row)open(row);});
