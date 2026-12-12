import {emailCodeTime, pastedEmailCode, calendarReminder, reminderChoices, orderEnd, upcomingTerms, termReminder, visibleOrders, formatManageDate,availableManageViews,accountSummary,selectManageView,manageSetupStep,manageRecoveryStep} from './manage-state.mjs';
import { portalApi, establishInvitationSession, parseInvitation } from './portal-client.mjs';
import { mountBilling } from './billing.mjs';
import { setupPasskeys, renderPasskeys } from './passkeys.mjs';
const $ = id => document.getElementById(id);
const trialActionLabel = action => action === 'continue' ? 'Continue trial checkout' : 'Start 15-day trial';
let challengeId,accountSerial=0,accountValue,activeView='overview',initialViewApplied=false,authSerial=0;
async function run(work,output=$('portal-status')) {
  const buttons = [...document.querySelectorAll('button')].filter(button=>!button.closest('form[method="dialog"]')).map(button=>[button,button.disabled]); buttons.forEach(([button])=>{button.disabled=true;});document.querySelector('main').setAttribute('aria-busy','true');
  try { output.textContent='';await work(); } catch (error) { output.textContent = error.message; }
  finally { buttons.forEach(([button,disabled])=>{if(button.isConnected)button.disabled=disabled;});document.querySelector('main').setAttribute('aria-busy','false'); }
}
function link(label, path, primary = false) { const node = document.createElement('a'); node.className = `button ${primary ? 'primary' : 'secondary'}`; node.textContent = label; node.href = path; return node; }
const query = new URLSearchParams(location.search);
const subscribing = query.get('subscribe') === 'personal';let authMode=subscribing?'signup':'signin';
let signupChallengeId;
function showLogin() {
  $('portal-status').after($('passkey-status'));document.body.dataset.manageState='auth';$('manage-auth').hidden=false;$('portal-account').hidden=true;
  $('portal-login').hidden=authMode!=='signin';$('portal-signup').hidden=authMode!=='signup';
  $('portal-existing-title').hidden=true;$('portal-signup-alternative').hidden=true;
  $('portal-title').textContent='127Vaults Manage';
  $('portal-description').textContent=authMode==='signup'?'Verify your email, then review your Personal subscription.':'Sign in for your subscriptions, downloads and account security.';
  for(const button of document.querySelectorAll('[data-auth-mode]'))button.setAttribute('aria-pressed',String(button.dataset.authMode===authMode));
}
const codeTimers = new Map();
function stopCodeClock(mode) {
  clearInterval(codeTimers.get(mode));
  codeTimers.delete(mode);
  $(mode + '-code-time').textContent = '';
  $(mode + '-paste-help').textContent = '';
  $(mode + '-change-email').textContent = 'Use a different email';
}
function startCodeClock(mode, started) {
  stopCodeClock(mode);
  const display = $(mode + '-code-time');
  const update = () => {
    const now = Date.now();
    display.textContent = emailCodeTime(started, now);
    if (now - started >= 600000) {
      clearInterval(codeTimers.get(mode));
      codeTimers.delete(mode);
      $(mode + '-change-email').textContent = 'Return to email';
    }
  };
  codeTimers.set(mode, setInterval(update, 1000));
  update();
}
for (const [mode, id] of [['signin', 'code'], ['signup', 'signup-code']]) {
  const field = $(id);
  const help = $(mode + '-paste-help');
  field.addEventListener('paste', event => {
    if (!event.clipboardData) return;
    event.preventDefault();
    const value = pastedEmailCode(event.clipboardData.getData('text/plain'));
    if (value === null) {
      field.value = '';
      help.textContent = 'Paste just the six digits, or type the code from your email.';
      return;
    }
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  field.addEventListener('input', () => { help.textContent = ''; });
}
function resetEmailStep(signup=false){
  stopCodeClock(signup ? 'signup' : 'signin');
  authSerial++;
  const start=$(signup?'signup-start':'email-start'),complete=$(signup?'signup-complete':'email-complete');start.hidden=false;complete.hidden=true;
  $(signup?'signup-code':'code').value='';if(signup)signupChallengeId=null;else challengeId=null;
}
for(const button of document.querySelectorAll('[data-auth-mode]'))button.addEventListener('click',()=>{authMode=button.dataset.authMode;const url=new URL(location.href);if(authMode==='signup')url.searchParams.set('subscribe','personal');else url.searchParams.delete('subscribe');history.replaceState(null,'',url.pathname+url.search);resetEmailStep();resetEmailStep(true);$('portal-status').textContent='';$('signup-status').textContent='';showLogin();$(authMode==='signup'?'signup-email':'email').focus();});
$('signin-change-email').addEventListener('click',()=>{resetEmailStep();$('portal-status').textContent='';$('email').focus();});
$('signup-change-email').addEventListener('click',()=>{resetEmailStep(true);$('signup-status').textContent='';$('signup-email').focus();});
function setAccountView(name){
  if(!accountValue)return;activeView=selectManageView(name,accountValue);
  const sections={overview:'manage-overview',subscriptions:'portal-orders',cloud:'portal-cloud',security:'passkey-settings',plans:'portal-plans'};
  for(const [view,id]of Object.entries(sections))$(id).hidden=view!==activeView;
  for(const button of $('manage-account-nav').querySelectorAll('button'))button.setAttribute('aria-current',button.dataset.view===activeView?'page':'false');
  const url=new URL(location.href);url.searchParams.set('view',activeView);history.replaceState(null,'',url.pathname+url.search);
}
function renderWorkspace(value){
  accountValue=value;const labels={overview:'Overview',subscriptions:'Subscriptions & access',cloud:'Cloud workspaces',security:'Sign-in & security',plans:'Plans'};
  $('manage-account-nav').replaceChildren();for(const view of availableManageViews(value)){const button=element('button',labels[view]);button.type='button';button.dataset.view=view;button.addEventListener('click',()=>setAccountView(view));$('manage-account-nav').append(button);}
  const summary=accountSummary(value),overview=$('manage-overview');overview.replaceChildren();
  const metrics=element('div','', 'manage-summary-grid');
  for(const [label,count,view]of [['Self-hosted access',summary.access,'subscriptions'],['Active subscriptions',summary.activeSubscriptions,'subscriptions'],['Cloud workspaces',summary.cloud,'cloud']]){if(view==='cloud'&&!availableManageViews(value).includes('cloud'))continue;const card=element('button','', 'manage-summary-card');card.type='button';card.append(element('span',label),element('strong',String(count??'—')));if(availableManageViews(value).includes(view))card.addEventListener('click',()=>setAccountView(view));else card.disabled=true;metrics.append(card);}overview.append(metrics);
  const next=element('section','', 'access-card manage-next-step');next.append(element('span','YOUR NEXT STEP','trial-section-label'));
  const current = value.requests.find(row => !row.installationId && manageSetupStep(row) && !(Date.parse(row.expiresAt) <= Date.now()))
    ?? value.requests.find(row => manageSetupStep(row)) ?? value.requests.find(row => row.billingStatus) ?? value.requests[0];
  if (current) {
    const setup = manageSetupStep(current);
    const recovery = manageRecoveryStep(current);
    next.replaceChildren(element('span', planName(current.plan) + ' · Ref ' + current.id.slice(0, 8), 'trial-section-label'));
    const heading = element('h2', setup ? 'Resume setup' : orderStatus(current));
    heading.tabIndex = -1;
    next.append(heading);
    if (setup) {
      const path = '/trial?request=' + encodeURIComponent(current.id);
      const expired = Date.parse(current.expiresAt) <= Date.now();
      next.append(element('p', setup.detail), link(setup.label, expired ? '/setup-guide#recovery' : path, true));
      if (!expired && !current.installationId) {
        const refresh = element('button', 'Refresh activation status', 'button secondary');
        refresh.type = 'button';
        refresh.addEventListener('click', () => run(async () => {
          await account();
          $('manage-overview').querySelector('h2')?.focus();
          $('portal-status').textContent = 'Activation status refreshed.';
        }));
        next.append(refresh);
      }
    } else if (recovery) appendRecoveryStep(next, recovery);
    else if (current.billingStatus) {
      next.append(element('p', current.state === 'purchase_pending'
        ? 'Setup is waiting for confirmed access. Review your order before installing.'
        : 'Downloads are unavailable. Check your subscription for the next step.'));
      const review = orderLink(current, 'Review subscription');
      review.className = 'button primary';
      next.append(review);
    } else {
      next.append(element('p', current.state === 'requested' ? 'Check back here after your request is reviewed.' : 'Setup is unavailable for this request.'),
        viewButton('View access status', 'subscriptions'));
    }
  }
  else if(value.cloudTenants?.length){next.append(element('h2','Your Cloud workspace'),element('p','Review your family workspace and access its settings.'),viewButton('View Cloud workspaces','cloud'));}
  else if(value.cloudUnavailable){next.append(element('h2','Cloud details are unavailable'),element('p','Your account is signed in. Open Cloud workspaces for the current status, or try again later.'),viewButton('View Cloud status','cloud'));}
  else{next.append(element('h2','Your account is ready'),element('p',value.scope==='email'?'Choose a plan or open an invitation to get started.':'This invitation has no available access. Contact your inviter for help.'));if(value.scope==='email')next.append(viewButton('Explore plans','plans'));}
  if (value.trialAction && !current) {
    const trial = element('button', trialActionLabel(value.trialAction), 'button primary');
    trial.type = 'button';
    trial.addEventListener('click', () => {
      setAccountView('plans');
      $('trial-consent').focus();
    });
    next.append(trial);
  }
  overview.prepend(next);
  const upcoming = upcomingTerms(value.requests);
  if (upcoming.length) {
    const section = element('section', '', 'manage-upcoming');
    section.setAttribute('aria-labelledby', 'upcoming-heading');
    const heading = element('h2', 'In the next 30 days');
    heading.id = 'upcoming-heading';
    section.append(heading);
    const list = element('ul');
    for (const { row, label, end, cancellation } of upcoming) {
      const item = element('li');
      const date = element('time', formatManageDate(end));
      date.dateTime = new Date(end).toISOString();
      date.title = new Date(end).toLocaleString();
      const detail = element('div');
      const reference = planName(row.plan) + ' / Ref ' + row.id.slice(0, 8);
      detail.append(element('strong', reference), element('p', label));
      const action = cancellation ? 'Review cancellation' : row.paidThrough ? 'Review billing' : 'Review license';
      const review = orderLink(row, action);
      review.setAttribute('aria-label', action + ' for ' + reference);
      item.append(date, detail, review);
      const reminder = calendarOptions(end, reference);
      if (reminder) item.append(reminder);
      list.append(item);
    }
    section.append(list);
    if (upcoming.some(({ row, cancellation }) => row.paidThrough && !cancellation)) {
      section.append(element('p', 'A billing period can end while a subscription continues. Check billing for renewal details.'));
    }
    overview.append(section);
  }
  if (value.scope === 'email') {
    const recovery = element('div', '', 'manage-recovery-options');
    const security = viewButton('Recover your Manage account', 'security');
    security.className = 'auth-text-button';
    security.addEventListener('click', () => $('pqc-recovery-rotate')?.closest('section')?.querySelector('h3')?.focus());
    recovery.append(security, element('span', 'Manage recovery does not recover vault contents.'));
    overview.append(recovery);
  }
  if(value.scope!=='email')overview.append(element('p','This session is limited to the invitation you opened. Sign out and verify your email to see all of your account.','manage-scope-note'));
  function viewButton(text,view){const button=element('button',text,'button primary');button.type='button';button.addEventListener('click',()=>setAccountView(view));return button;}
}
function clearOrderTools() {
  const search = $('order-query'), status = $('order-status'), sort = $('order-sort');
  search.oninput = status.onchange = sort.onchange = $('order-reset').onclick = null;
  search.value = '';
  status.replaceChildren(new Option('All statuses', ''));
  sort.value = 'recent';
  $('order-count').textContent = '';
  $('order-tools').hidden = true;
}
function clearAccount(){clearOrderTools();activeView='overview';initialViewApplied=false;accountSerial++;accountValue=null;$('portal-account').hidden=true;$('portal-requests').replaceChildren();$('portal-cloud-tenants').replaceChildren();$('passkey-list').replaceChildren();$('manage-overview').replaceChildren();$('portal-identity').textContent='';$('personal-consent').checked=false;$('trial-consent').checked=false;$('personal-installation').value='';delete $('personal-installation').dataset.initialized;const panel=$('billing-panel');if(panel.open)panel.close();panel.replaceWith(billingPanel.cloneNode(true));}
function element(tag, label, className) {
  const node = document.createElement(tag);
  if (label) node.textContent = label;
  if (className) node.className = className;
  return node;
}
const planName = plan => ({
  personal: 'Personal Self-Hosted', commercial: 'Commercial Self-Hosted', cloud: '127Vaults Cloud',
})[plan?.startsWith('commercial-') ? 'commercial' : plan] ?? plan;
function renderPlans(value) {
  $('portal-plans').hidden = value.scope !== 'email';
  $('personal-buy').hidden = !value.canBuyPersonal;
  $('personal-trial').hidden = !value.trialAction;
  $('personal-trial-button').textContent = trialActionLabel(value.trialAction);
  const target = $('personal-installation');
  const selected = target.value;
  const options = value.requests.filter(row => row.convertible);
  target.replaceChildren(element('option', 'Set up a new installation'));
  target.firstChild.value = '';
  for (const row of options) {
    const option = element('option', `Convert ${orderKind(row)} · Server ${row.installationId.slice(0, 8)}`);
    option.value = row.id;
    target.append(option);
  }
  if (options.some(row => row.id === selected)) target.value = selected;
  else if (!target.dataset.initialized) {
    const trial = options.find(row => row.kind === 'personal-trial');
    if (trial) target.value = trial.id;
    target.dataset.initialized = '1';
  }
  target.closest('label').hidden = !options.length;
  const order = value.requests.find(row => row.plan === 'personal' && row.billingStatus && row.billingMode === value.purchaseMode);
  $('personal-plan-action').replaceChildren();
  const trial = value.requests.find(row => row.kind === 'personal-trial' && row.setupAvailable);
  if (trial) $('personal-plan-action').append(link('Open trial downloads and setup', `/trial?request=${encodeURIComponent(trial.id)}`));
  if (!value.canBuyPersonal && order && value.scope === 'email') {
    const label = ({ offered: 'Continue checkout', checkout_pending: 'Continue checkout', failed: 'Retry payment', cancelled: 'Subscribe again', expired: 'Subscribe again' })[order.billingStatus] ?? 'Manage plan';
    $('personal-plan-action').append(orderLink(order, label));
  }
  $('personal-test').hidden = value.purchaseMode !== 'test_mode';
  $('personal-terms-copy').textContent = value.purchaseMode === 'test_mode'
    ? ' for this test checkout. Use a Dodo test card.'
    : ' and agree to annual billing at $20 USD plus applicable tax.';
}
const billingPanel = $('billing-panel').cloneNode(true);
$('portal-account').prepend(document.querySelector('.portal-session'));document.querySelector('.portal-session').after($('portal-return'));
function appendRecoveryStep(container, recovery) {
  container.append(element('p', recovery.detail), link(recovery.label, '/setup-guide#recovery'));
}
function calendarOptions(end, reference) {
  const choices = reminderChoices(end);
  if (!choices.length) return null;
  const details = element('details', '', 'term-calendar');
  const summary = element('summary', 'Save a calendar reminder');
  summary.setAttribute('aria-label', 'Save a calendar reminder for ' + reference);
  const timing = element('label', 'Remind me ');
  const select = element('select');
  for (const { seconds, label } of choices) {
    const date = new Date(Date.parse(end) - seconds * 1000);
    select.add(new Option(label + ' (' + date.toLocaleString() + ')', String(seconds)));
  }
  timing.append(select);
  const named = element('label');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  named.append(checkbox, document.createTextNode(' Include 127 Vaults in the event title'));
  const explanation = element('p',
    'The file contains a private event with a generic title and no account or order details. Import it into a calendar you trust. Your calendar controls sharing and notifications.');
  const save = element('button', 'Download .ics', 'button secondary');
  save.type = 'button';
  const status = element('p');
  status.setAttribute('role', 'status');
  save.addEventListener('click', () => {
    status.textContent = '';
    try {
      const file = calendarReminder(end, Number(select.value), checkbox.checked);
      const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'account-reminder.ics';
      try {
        link.click();
        status.textContent = 'Open the file to add the reminder. If your term changes, update the calendar entry separately.';
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      status.textContent = 'Could not create the reminder. Refresh to check which times are still available.';
    }
  });
  details.append(summary, explanation, timing, named, save, status);
  return details;
}

function orderLink(row, label) {
  const order = link(label, `${row.billingStatus?'/billing':'/portal?view=subscriptions&record=1'}${row.billingStatus?'?':'&'}request=${encodeURIComponent(row.id)}`);
  order.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const panel = billingPanel.cloneNode(true);
    $('billing-panel').replaceWith(panel);
    panel.querySelector('#billing-title').textContent = planName(row.plan) || 'Access details';
    panel.querySelector('#billing-reference').textContent = orderKind(row) + ' · Ref ' + row.id.slice(0, 8);
    const billing = panel.querySelector('#billing-state');
    const downloads = panel.querySelector('#billing-download');
    const setup = manageSetupStep(row);
    const path = '/trial?request=' + encodeURIComponent(row.id);
    const expired = Date.parse(row.expiresAt) <= Date.now();
    const activation = row.replacementReady ? 'Previous server retired · replacement pending'
      : row.installationId ? 'Bound to server ' + row.installationId.slice(0, 8)
      : row.installationId === null ? 'No server activated' : 'Activation unavailable';

    function showDetails(value) {
      const expiry = formatManageDate(row.expiresAt);
      const license = expired ? 'Expired · ' + expiry
        : row.replacementReady ? 'Existing terms apply'
        : value?.hasLicense === true ? 'Issued'
        : value?.hasLicense === false ? 'No license issued'
        : row.installationId ? 'Binding recorded · check local Server Admin' : 'Details unavailable';
      const fields = [['License', license], ['Server activation', activation]];
      if (!expired && expiry !== '—') fields.push(['License expires', expiry]);
      if (row.maxUsers) fields.push(['Licensed users', String(row.maxUsers)]);
      const grid = panel.querySelector('#activation-details');
      grid.replaceChildren();
      for (const [title, detail] of fields) {
        const field = element('div');
        field.append(element('dt', title), element('dd', detail));
        grid.append(field);
      }
      if (!value) return;
      billing.textContent = orderStatus({ billingStatus: value.status, cancelAtPeriodEnd: value.cancelAtPeriodEnd });
      if (value.status === 'active' && value.hasSubscription && !value.cancelAtPeriodEnd) {
        billing.textContent += ' · No cancellation scheduled';
      }
      const through = formatManageDate(value.paidThrough);
      const period = value.cancelAtPeriodEnd ? 'Access ends'
        : ['cancelled', 'expired'].includes(value.status) ? 'Paid through' : 'Current period through';
      panel.querySelector('#billing-period').textContent = through === '—'
        ? 'Billing period unavailable' : period + ' ' + through;
      const action = downloads.querySelector('a');
      if (action) action.className = panel.querySelector('#checkout').hidden ? 'button primary' : 'button secondary';
    }
    showDetails();
    billing.textContent = row.billingStatus ? 'Checking billing…' : 'No subscription listed';
    if (setup && !expired) {
      downloads.append(element('h3', 'Install and connect'), element('p', setup.detail),
        link(setup.label, path, true));
      if (row.installationId && accountValue.scope !== 'installer') {
        downloads.append(link('Replace a lost server', path + '&action=replace'));
      }
    } else if (setup) {
      downloads.append(link('Open the recovery guide', '/setup-guide#recovery'));
    }
    const recovery = manageRecoveryStep(row);
    if (recovery) appendRecoveryStep(panel.querySelector('#billing-download'), recovery);
    if(row.state==='approved' && row.setupAvailable !== false){
      if(accountValue?.scope==='email')addPrivateLinkAction('Create client download link','client-link','Open client joining page');
    }
    function addPrivateLinkAction(label,endpoint,openLabel){const button=element('button',label,'button secondary');button.type='button';button.addEventListener('click',()=>run(async()=>{const result=await portalApi(endpoint,{requestId:row.id});const url=new URL(result.link);if(url.origin!==location.origin||!['/trial','/trial.html','/join','/join.html'].includes(url.pathname))throw Error('The private link could not be verified.');const box=element('div','', 'manage-private-link');const note=element('p',endpoint==='client-link'?'Client apps only. This does not grant server administration or create a vault account.':'Use this private link in the installer. Keep it within your authorized installation.');const input=element('input');input.readOnly=true;input.value=result.link;input.setAttribute('aria-label',label);const copy=element('button','Copy link','button secondary');copy.type='button';copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(input.value);note.textContent='Link copied. Share it only with the intended recipient.';}catch{input.select();note.textContent='Select and copy the link.';}});box.append(note,input,copy,link(openLabel,result.link));button.replaceWith(box);},panel.querySelector('#status')));panel.querySelector('#billing-download').append(button);}
    panel.addEventListener('close',()=>order.focus(),{once:true});panel.showModal();
    if (row.billingStatus) mountBilling(panel, row.id, undefined, showDetails);
    else panel.querySelector('#status').textContent=row.state==='requested'?'Your access request is awaiting approval.':orderStatus(row);

  });
  return order;
}
function orderStatus(row) {
  if (row.billingStatus === 'active' && row.state === 'purchase_pending') return 'Verifying subscription';
  if (row.cancelAtPeriodEnd && row.billingStatus === 'active') return 'Cancellation scheduled';
  return ({
    offered: 'Ready for checkout', checkout_pending: 'Payment pending', active: 'Active',
    failed: 'Payment failed', cancelled: 'Cancelled', expired: 'Expired', on_hold: 'On hold',
    past_due: 'Past due', paused: 'Paused', refunded: 'Refunded', disputed: 'Disputed',
  })[row.billingStatus] ?? (row.billingStatus ? 'Status unavailable' : ({
    approved: row.expiresAt && Date.parse(row.expiresAt) <= Date.now() ? 'Expired' : 'Approved',
    requested: 'Awaiting review', closed: 'Closed', rejected: 'Declined', converted: 'Converted to Personal',
  })[row.state] ?? 'Pending');
}
function orderKind(row) {
  if (row.kind === 'personal-trial') return '15-day Personal trial';
  if (row.billingMode === 'test_mode') return 'Test subscription';
  if (row.kind === 'development') return 'Development license';
  if (row.billingStatus) return 'Subscription';
  if (row.kind === 'trial') return 'Unpaid trial';
  return 'Access request';
}
function renderOrders(value) {
  const query=new URLSearchParams(location.search);
  const rows = [...value.requests].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const returning = query.get('billing') === 'return';
  // Older hosted sessions return without the order reference.
  const selected = query.get('request') ?? (returning
    ? rows.filter(row => row.checkoutStartedAt).sort((a, b) => Date.parse(b.checkoutStartedAt) - Date.parse(a.checkoutStartedAt))[0]?.id
    : undefined);
  const current = rows.find(row => row.id === selected);
  const notice = $('portal-return');
  notice.hidden = !returning || !current;
  if (!notice.hidden) {
    const confirmed = current.state === 'approved' && Boolean(current.paidThrough);
    const detail = confirmed ? `${current.billingMode === 'test_mode' ? 'Test subscription' : 'Subscription'} confirmed. Your downloads and license setup are ready.`
      : current.billingStatus === 'failed' ? 'Payment did not complete. Access is still locked.'
      : 'We’re confirming your subscription. Downloads will appear here once access is ready.';
    notice.textContent = `${planName(current.plan)} — ${detail}`;
  }
  const body = $('portal-requests');
  body.replaceChildren();
  $('portal-orders').hidden = !rows.length;
  if(!rows.length){const tr=element('tr'),td=element('td','No subscriptions or self-hosted access requests yet.');td.colSpan=5;tr.append(td);body.append(tr);}
  if (current) {
    rows.splice(rows.indexOf(current), 1);
    rows.unshift(current);
  }
  const entries = [];
  for (const row of rows) {
    const entry = element('tr');
    if (row === current) entry.className = 'portal-selected-order';
    const name = element('th', planName(row.plan));
    name.scope = 'row';
    name.append(element('small', `Ref ${row.id.slice(0, 8)}`));
    if (row.installationId) {
      const installation = element('small', `Server ${row.installationId.slice(0, 8)}`);
      installation.title = row.installationId;
      name.append(installation);
    }
    if (row.maxUsers) name.append(element('small', `${row.maxUsers} licensed users`));
    const kind = element('td');kind.dataset.label='Access type';
    kind.append(element('span', orderKind(row), row.billingMode === 'test_mode' || row.kind === 'development' ? 'portal-state' : ''));
    const end = orderEnd(row);
    const dates = element('td', end ? formatManageDate(end) : '—');
    dates.dataset.label='End date';
    if (end) dates.append(element('small', row.paidThrough
      ? row.billingMode === 'test_mode' ? 'Test period ends' : 'Subscription active through'
      : 'License expires'));
    const reminder = termReminder(row);
    if (reminder) dates.append(element('small', reminder, 'term-reminder'));
    if (end && row.kind === 'personal-trial' && row.state !== 'converted') {
      dates.append(element('small', `Reads and exports until ${formatManageDate(new Date(Date.parse(end) + 30 * 86400000).toISOString())}`));
    }
    const action = element('td');action.dataset.label='Actions';
    const actions = element('div', '', 'portal-table-actions');
    if(row.state==='approved' && row.setupAvailable !== false)actions.append(link('Downloads and setup','/trial?request='+encodeURIComponent(row.id),true));
    if(row.kind==='personal-trial' && row.convertible) {
      const subscribe = element('button', 'Subscribe for this server', 'button secondary');
      subscribe.type = 'button';
      subscribe.addEventListener('click', () => {
        setAccountView('plans');
        $('personal-installation').value = row.id;
        $('personal-consent').focus();
      });
      if (value.canBuyPersonal) actions.append(subscribe);
    }
    actions.append(orderLink(row,row.billingStatus?'Manage subscription':'View access details'));
    if (row.customerRecheck) {
      const { remaining, availableAt } = row.customerRecheck;
      if (remaining <= 0) {
        actions.append(element('small', 'Both rechecks used. Contact support if access is still pending.'));
      } else {
        const recheck = element('button', 'Recheck payment', 'button secondary');
        const note = element('small');
        recheck.type = 'button';
        const updateAvailability = () => {
          recheck.disabled = Date.now() < availableAt;
          note.textContent = recheck.disabled
            ? `Available at ${new Date(availableAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}.`
            : `${remaining} of 2 rechecks remaining.`;
        };
        updateAvailability();
        if (recheck.disabled) window.setTimeout(updateAvailability, availableAt - Date.now());
        recheck.addEventListener('click', () => {
          recheck.disabled = true;
          run(async () => {
            try {
              const result = await billingPost(`${encodeURIComponent(row.id)}/recheck`, {});
              await account();
              $('portal-status').textContent = result.accessReady
                ? 'Subscription confirmed.' : 'Dodo has not confirmed access yet.';
            } catch (error) {
              await account();
              throw error;
            }
          });
        });
        actions.append(recheck, note);
      }
    }
    action.append(actions);
    entry.append(name, kind, (()=>{const td=element('td');td.dataset.label='Status';td.append(element('span',orderStatus(row),'portal-state '+(row.billingStatus==='active'&&row.state==='approved'?'success':'')));return td;})(), dates, action);
    body.append(entry);
    entries.push({
      entry, end, status: orderStatus(row),
      search: [planName(row.plan), orderKind(row), 'Ref ' + row.id.slice(0, 8),
        row.installationId ? 'Server ' + row.installationId.slice(0, 8) : ''].join(' ').toLowerCase()
    });
  }
  const search = $('order-query'), status = $('order-status'), sort = $('order-sort');
  $('order-tools').hidden = entries.length < 2;
  status.replaceChildren(new Option('All statuses', ''));
  for (const name of [...new Set(entries.map(entry => entry.status))].sort()) {
    status.add(new Option(name, name));
  }
  function applyFilters() {
    if (!entries.length) {
      $('order-count').textContent = '';
      return;
    }
    const visible = visibleOrders(entries, { query: search.value, status: status.value, sort: sort.value });
    body.replaceChildren(...visible.map(item => item.entry));
    $('order-count').textContent = !visible.length ? 'No matching orders. Reset to see all access records.'
      : entries.length > 1 ? visible.length + ' of ' + entries.length + ' records' : '';
  }
  function reset() {
    search.value = status.value = '';
    sort.value = 'recent';
    applyFilters();
  }
  search.oninput = status.onchange = sort.onchange = applyFilters;
  $('order-reset').onclick = () => { reset(); search.focus(); };
  reset();
}
async function billingPost(path, value) {
  const response = await fetch('/api/billing/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
  if (!response.ok) {
    if (path.endsWith('/recheck')) throw Error('Recheck could not complete. See the current availability on your order.');
    throw Error('Checkout could not be opened. Check your order below or contact support.');
  }
  return response.json();
}
function openCheckout(checkoutUrl) {
  const destination = new URL(checkoutUrl);
  if (destination.protocol !== 'https:' || !/(^|\.)dodopayments\.com$/.test(destination.hostname)
    || destination.username || destination.password) throw Error('Invalid checkout destination.');
  location.assign(destination.href);
}
$('personal-trial').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const trial = await billingPost('personal-trial', { acceptTerms: $('trial-consent').checked });
    if (trial.ready) await account();
    else openCheckout(trial.checkoutUrl);
  });
});
$('personal-buy').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const convertRequestId = $('personal-installation').value;
    const { requestId } = await billingPost('personal-order', { acceptTerms: $('personal-consent').checked,
      ...(convertRequestId ? { convertRequestId } : {}) });
    try {
      const { checkoutUrl } = await billingPost(`${encodeURIComponent(requestId)}/checkout`, {});
      openCheckout(checkoutUrl);
    } catch (error) {
      await account();
      throw error;
    }
  });
});
async function account() {
  const serial=++accountSerial,route=new URLSearchParams(location.search);
  // Hosted return parameters may select an owned row for display. Fulfillment
  // runs through provider webhooks and reconciliation, independent of page loads.
  const value = await portalApi('me');
  if(serial!==accountSerial)return;
  stopCodeClock('signin');
  stopCodeClock('signup');
  $('code').value = $('signup-code').value = '';
  challengeId = signupChallengeId = null;
  document.body.dataset.manageState='account';$('manage-auth').hidden=true;
  $('portal-title').textContent=value.scope==='email'?'Your account':'Your invitation';$('portal-description').textContent='Subscriptions, server setup and account security, in one place.';
  $('portal-login').hidden = true; $('portal-account').hidden = false;
  $('portal-signup').hidden = true; $('portal-existing-title').hidden = true;
  $('portal-signup-alternative').hidden = true;
  $('portal-identity').textContent = value.email ? `Signed in as ${value.email}` : value.scope === 'installer' ? 'Signed in with an installer setup link. This session opens installation downloads and licensing only.' : 'Signed in with an invitation. This session opens only that invitation.';
  const cloud = $('portal-cloud');
  const tenants = value.cloudTenants ?? [];
  cloud.hidden = !tenants.length && !value.cloudUnavailable;
  const cloudCards = $('portal-cloud-tenants');
  cloudCards.replaceChildren();
  if (value.cloudUnavailable) cloudCards.textContent = 'Cloud details are temporarily unavailable.';
  for (const tenant of tenants) {
    if (typeof tenant.slug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant.slug)) continue;
    const canonicalUrl = `https://cloud.127vaults.com/t/${tenant.slug}/`;
    if (tenant.canonicalUrl !== canonicalUrl) continue;
    const card = document.createElement('article'); card.className = 'access-card portal-request';
    const title = document.createElement('h3'); title.textContent = tenant.slug;
    const summary = document.createElement('p');
    const state = { reserved: 'Reserved', prepared: 'Awaiting activation', active: 'Active', suspended: 'Suspended' }[tenant.state] ?? tenant.state;
    summary.textContent = `${state} · ${tenant.maxActiveUsers} seats allocated by 127Vaults`;
    const note = document.createElement('p'); note.textContent = 'Billing and seat purchases are arranged with 127Vaults during the pilot.';
    card.append(title, summary, note);
    if (tenant.state === 'active') {
      const signIn = document.createElement('p');
      signIn.textContent = 'Family settings require a separate vault-owner sign-in.';
      card.append(link('Open family settings', `${canonicalUrl}?settings=family`), signIn);
    }
    cloudCards.append(card);
  }
  renderPlans(value);
  renderWorkspace(value);
  renderOrders(value);
  $('passkey-settings').querySelector('h2').after($('passkey-status'));
  try{await renderPasskeys(value.scope === 'email');}catch(error){if(error.status===401)throw error;$('passkey-status').textContent='Passkey settings are temporarily unavailable. You can still use the rest of your account.';}
  if(serial!==accountSerial)return;setAccountView(initialViewApplied?activeView:route.get('view')??(route.get('billing')==='return'?'subscriptions':null)??(authMode==='signup'&&value.canBuyPersonal?'plans':activeView));initialViewApplied=true;
  $('portal-status').textContent = value.requests.length || value.canBuyPersonal || !cloud.hidden ? '' : 'There are no available requests for this session. Verify your email or use a current invitation.';
}
$('email-start').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  const started = Date.now();
  const serial=++authSerial,email=$('email').value.trim();const result = await portalApi('start', { email });if(serial!==authSerial)return;challengeId = result.challengeId;
  $('email-start').hidden=true;$('email-code-context').textContent='Enter the code sent to '+email+'.';
  startCodeClock('signin', started);
  $('email-complete').hidden = false; $('portal-status').textContent = result.message; $('code').value = ''; $('code').focus();
}); });
$('signup-start').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  const started = Date.now();
  const serial=++authSerial,email=$('signup-email').value.trim();const result = await portalApi('start', { email });if(serial!==authSerial)return;
  signupChallengeId = result.challengeId;
  $('signup-start').hidden=true;$('signup-code-context').textContent='Enter the code sent to '+email+'.';
  startCodeClock('signup', started);
  $('signup-complete').hidden = false;
  $('signup-status').textContent = result.message;
  $('signup-code').value = ''; $('signup-code').focus();
}); });
$('signup-complete').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  await portalApi('complete', { challengeId: signupChallengeId, code: $('signup-code').value.trim() });
  $('signup-code').value = ''; await account();
  setAccountView('plans');$('portal-plans').scrollIntoView({ block: 'start' });
}); });
$('email-complete').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  await portalApi('complete', { challengeId, code: $('code').value.trim() }); $('code').value = ''; await account();
}); });
$('invite-login').addEventListener('submit', event => { event.preventDefault(); run(async () => {
  const value = parseInvitation($('invitation').value.trim()); await establishInvitationSession(value.requestId, value.token);
  $('invitation').value = ''; await account();
}); });
$('portal-logout').addEventListener('click', () => run(async () => {
  await portalApi('logout', {});authMode='signin';const url=new URL(location.href);url.searchParams.delete('subscribe');url.searchParams.delete('view');history.replaceState(null,'',url.pathname+url.search);clearAccount();resetEmailStep();resetEmailStep(true);for(const id of ['email','signup-email','passkey-name'])$(id).value='';showLogin();
  $('portal-cloud').hidden = true; $('portal-cloud-tenants').replaceChildren();
  $('personal-consent').checked = false;
  $('portal-requests').replaceChildren(); $('portal-identity').textContent = ''; $('portal-status').textContent = 'Signed out.';
}));
document.addEventListener('manage-session-ended',()=>{clearAccount();resetEmailStep();resetEmailStep(true);showLogin();});
setupPasskeys(account);
account().catch(error => { showLogin(); $('portal-status').textContent = error.status === 401 ? '' : error.message; });
