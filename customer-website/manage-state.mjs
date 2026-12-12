export function availableManageViews(value){
 const views=['overview','subscriptions'];
 if(value.cloudTenants?.length||value.cloudUnavailable)views.push('cloud');
 if(value.scope==='email')views.push('security','plans');
 return views;
}
export function accountSummary(value){
 return {access:value.requests.length,activeSubscriptions:value.requests.filter(row=>row.billingStatus==='active'&&row.state==='approved'&&row.billingMode!=='test_mode').length,cloud:value.cloudUnavailable?null:value.cloudTenants?.length??0};
}
export function selectManageView(requested,value){return availableManageViews(value).includes(requested)?requested:'overview';}

export function formatManageDate(value){const date=new Date(value);return value&&Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric'}).format(date):'—';}


export function manageSetupStep(row, now = Date.now()) {
  if (row.state !== 'approved' || row.setupAvailable === false) return null;
  const expiry = row.expiresAt ? Date.parse(row.expiresAt) : null;
  if (expiry !== null && Number.isFinite(expiry) && expiry <= now) return {
    label: 'Review recovery options', detail: 'The license term has ended. Check recovery options for the existing server.',
  };
  if (row.replacementReady) return {
    label: 'Set up the replacement', detail: 'The previous binding is retired. Set up a fresh server using the existing license terms.',
  };
  if (row.installationId) return {
    label: 'Get Desktop', detail: 'The license is bound to a server. Use local Server Admin to check its operating status. Select Desktop in the installer, then import the verified connection file from your server to create the first owner or connect a device.',
  };
  if (row.conversion) return {
    label: 'Complete license conversion', detail: 'Activate the license for the installation you selected at checkout.',
  };
  return { label: 'Download installer', detail: 'No server activation recorded. Choose your server’s operating system, then generate a private setup link and paste it into the installer.' };
}


export function manageRecoveryStep(row, now = Date.now()) {
  if (row.setupAvailable !== false || !row.installationId && !row.replacementReady) return null;
  const expires = row.expiresAt ? Date.parse(row.expiresAt) : NaN;
  return {
    label: 'Open the recovery guide',
    detail: Number.isFinite(expires) && expires <= now
      ? 'The license term ended. Check local Server Admin for current access and use the recovery instructions for this installation.'
      : 'Downloads are unavailable for this access record. Check local Server Admin and the recovery steps for your existing installation.',
  };
}

export function orderEnd(row) {
  if (row.state === 'purchase_pending') return null;
  const value = row.paidThrough ?? row.expiresAt;
  if (Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000) {
    return new Date(value).toISOString();
  }
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null;
}

export function termReminder(row, now = Date.now()) {
  const end = orderEnd(row);
  if (!end || row.state !== 'approved' || row.billingMode === 'test_mode' || row.kind === 'development') return '';
  if (['refunded', 'disputed', 'expired', 'failed'].includes(row.billingStatus)) return '';
  const remaining = Date.parse(end) - now;
  if (remaining <= 0 || remaining > 30 * 86400000) return '';
  if (!row.paidThrough) return 'License expires within 30 days';
  return row.cancelAtPeriodEnd || row.billingStatus === 'cancelled'
    ? 'Cancellation scheduled for the end of this period' : 'Current period ends within 30 days';
}

export function visibleOrders(entries, { query, status, sort }) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const visible = entries.filter(entry => (!status || entry.status === status)
    && words.every(word => entry.search.includes(word)));
  if (sort === 'end') visible.sort((a, b) => {
    if (!a.end) return b.end ? 1 : 0;
    if (!b.end) return -1;
    return Date.parse(a.end) - Date.parse(b.end);
  });
  return visible;
}

export function upcomingTerms(requests, now = Date.now()) {
  return requests.flatMap(row => {
    const label = termReminder(row, now);
    if (!label) return [];
    const end = orderEnd(row);
    const cancellation = Boolean(row.cancelAtPeriodEnd || row.billingStatus === 'cancelled');
    return [{ row, end, label, cancellation }];
  }).sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
}

const leadTimes = [
  { seconds: 7 * 86400, label: '7 days before' },
  { seconds: 86400, label: '1 day before' },
  { seconds: 3600, label: '1 hour before' },
];

export function reminderChoices(end, now = Date.now()) {
  if (typeof end !== 'string' || end.length > 40 || !Number.isFinite(now)) return [];
  const time = Date.parse(end);
  if (!Number.isFinite(time) || time - now > 30 * 86400000) return [];
  return leadTimes.filter(({ seconds }) => time - seconds * 1000 > now + 60000);
}

function calendarTime(time) {
  return new Date(time).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

// Only normalized timestamps, a fresh public event identifier and fixed text
// are allowed in the file. The caller never supplies an account or order object.
export function calendarReminder(end, seconds, includeBrand = false, now = Date.now()) {
  if (!reminderChoices(end, now).some(choice => choice.seconds === seconds)) {
    throw Error('That reminder time has passed. Refresh to see the available times.');
  }
  const start = Date.parse(end) - seconds * 1000;
  const title = includeBrand === true ? 'Review 127 Vaults access' : 'Review account term';
  const id = crypto.randomUUID();
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Account reminder//Calendar 1.0//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    'UID:' + id + '@calendar.invalid',
    'DTSTAMP:' + calendarTime(now),
    'DTSTART:' + calendarTime(start),
    'DTEND:' + calendarTime(start + 15 * 60000),
    'SUMMARY:' + title,
    'DESCRIPTION:Review the current term before it ends at ' + calendarTime(Date.parse(end)),
    'CLASS:PRIVATE',
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM',
    'TRIGGER:PT0S',
    'ACTION:DISPLAY',
    'DESCRIPTION:' + title,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

// Accept a single six-digit code, optionally split into two groups of three.
// Never extract arbitrary numbers from a pasted email or account identifier.
export function pastedEmailCode(value) {
  if (typeof value !== 'string' || value.length > 24) return null;
  const match = /^(\d{3})[ \u00a0\u202f-]?(\d{3})$/.exec(value.trim());
  return match ? match[1] + match[2] : null;
}

export function emailCodeTime(started, now) {
  if (!Number.isFinite(started) || !Number.isFinite(now) || now < started) {
    return 'Email codes expire after 10 minutes.';
  }
  const seconds = Math.ceil((started + 600000 - now) / 1000);
  if (seconds <= 0) return 'This code may have expired. Return to the email step to request another.';
  return 'Estimated time left ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
