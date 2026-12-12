export async function loadRequests(fetcher) {
  const response = await fetcher('/api/access-admin/requests');
  if (!response.ok) throw Error('Requests could not be loaded. Refresh and try again.');
  const data = await response.json();
  await Promise.all(data.requests.filter(row => row.billingStatus).map(async row => {
    if (Object.hasOwn(row,'billingMode')) { row.billingDetails={paidThrough:row.billingPaidThrough}; return; }
    const response = await fetcher('/api/access-admin/billing/' + encodeURIComponent(row.id));
    if (response.ok) { row.billingDetails = await response.json(); row.billingMode = row.billingDetails.mode; }
  }));
  return data;
}
export const billingModeLabel = row => row.billingMode === 'test_mode' ? 'Dodo test mode' : row.billingMode === 'live_mode' ? 'Dodo live mode' : 'Billing mode unverified';

// D1 uses Unix milliseconds. Legacy intake and lifecycle metadata use ISO text.
export function requestInstant(value) {
  if (typeof value === 'string') {
    const input = value.trim();
    if (/^-?\d{1,16}$/.test(input)) value = Number(input);
    else {
      const iso = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(input);
      if (!iso) return null;
      const calendar = new Date(iso[1] + '-' + iso[2] + '-' + iso[3] + 'T00:00:00Z');
      if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== input.slice(0, 10)) return null;
      value = Date.parse(input);
    }
  }
  return Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime()) ? value : null;
}

export function compareRequestTimes(a, b, direction = 1) {
  const first = requestInstant(a), second = requestInstant(b);
  if (first === null) return second === null ? 0 : 1;
  if (second === null) return -1;
  return (first - second) * direction;
}

export function requestTime(value, { dateOnly = false } = {}) {
  const instant = requestInstant(value);
  if (instant === null) return value == null || value === '' ? 'Time unavailable' : 'Invalid timestamp';
  const date = new Date(instant), time = document.createElement('time');
  time.dateTime = date.toISOString();
  time.textContent = dateOnly ? date.toLocaleDateString() : date.toLocaleString();
  if (dateOnly) time.title = date.toLocaleString();
  return time;
}

export function requestJourney(row, now = Date.now()) {
  const events = [];
  const add = (label, at) => events.push({ label, at });
  const expired = value => requestInstant(value) !== null && requestInstant(value) <= now;
  const bound = Boolean(row.installationId) && requestInstant(row.activatedAt) !== null;
  const installerIssued = row.setupLinkIssuedAt != null || row.setupLinkRecorded === true;
  const invitationIssued = row.invitationIssuedAt != null || row.canPreviewInvitation;
  const retired = row.retiredInstallations ?? [];
  const replacing = row.replacementRequest || row.replacementReady;
  const installationHistory = bound || row.activatedAt != null || retired.length || row.retiredInstallationId;

  add('Request received', row.receivedAt);
  if (row.approvedAt != null || row.state === 'approved') add('Access approved', row.approvedAt);
  if (invitationIssued) add('Access invitation issued', row.invitationIssuedAt);
  if (installerIssued) add(row.setupLinkSuperseded ? 'Previous installer setup link issued' : 'Installer setup link issued', row.setupLinkIssuedAt);
  if (bound || (installationHistory && row.activatedAt != null)) add('Initial license activation recorded', row.activatedAt);
  if (row.replacementRequest) add('Replacement requested', row.replacementRequest.requestedAt);
  for (const item of retired) {
    add('Installation retired', item.retiredAt);
    if (item.replacedAt != null) add('Replacement license activated', item.replacedAt);
  }
  if (row.replacementReady && !retired.length) add('Installation retired', null);
  if (row.state === 'closed' || row.state === 'rejected') add(row.state === 'rejected' ? 'Request declined' : 'Access closed', row.closedAt);
  if (expired(row.expiresAt)) add('License expired', row.expiresAt);
  if (invitationIssued && expired(row.linkExpiresAt)) add('Access invitation expired', row.linkExpiresAt);
  if (installerIssued && expired(row.setupLinkExpiresAt)) add('Installer setup link expired', row.setupLinkExpiresAt);
  if (row.archivedAt) add('Request archived', row.archivedAt);

  let label = 'Journey status unknown';
  let tone = '';
  if (row.state === 'rejected' || row.state === 'closed') { label = row.state === 'rejected' ? 'Declined' : 'Closed'; tone = 'warning'; }
  else if (replacing) { label = row.replacementReady ? 'Retired · replacement pending' : 'Replacement requested'; tone = 'warning'; }
  else if (expired(row.expiresAt)) { label = 'License expired'; tone = 'warning'; }
  else if (bound) { label = 'License activated'; tone = 'success'; }
  else if (installationHistory || row.installationId) label = 'Activation details incomplete';
  else if (installerIssued && row.setupLinkSuperseded) { label = 'Setup link superseded'; tone = 'warning'; }
  else if (installerIssued && expired(row.setupLinkExpiresAt)) { label = 'Setup link expired'; tone = 'warning'; }
  else if (installerIssued) label = 'Setup link issued';
  else if (invitationIssued) label = expired(row.linkExpiresAt) ? 'Access invitation expired' : 'Access invitation issued';
  else if (row.state === 'approved') label = 'Approved';
  else if (row.state === 'requested') label = 'Request received';
  else if (row.state === 'trial_pending') label = 'Checkout pending';
  return { label, tone, events: events.sort((a, b) => compareRequestTimes(a.at, b.at)) };
}

export function subscriptionInstallation(row, now = Date.now()) {
  if (row.replacementReady || row.replacementRequest) return {
    kind: 'replacement', license: row.replacementReady ? 'Previous license retired' : 'Replacement requested',
    activation: 'Replacement pending',
    detail: 'Use the access request and its installation history to review the replacement.',
    tone: 'warning',
  };
  if (!row.installationId && (row.retiredInstallationId || row.retiredInstallations?.length)) return {
    kind: 'retired', license: 'Previous license retired', activation: 'Installation retired',
    detail: 'Review the installation history for the retirement and any replacement.', tone: 'warning',
  };
  if (row.activationEvidence === 'none' && row.issuerLicenseStatus === 'none' && !row.installationId && row.activatedAt == null && !(row.replacementCount > 0)) return {
    kind: 'unactivated', license: 'No license issued', activation: 'No server activated',
    detail: 'Activate a new server through the usual setup flow when access is available. No rollover is needed.', tone: '',
  };
  const bindingRecorded = typeof row.installationId === 'string' && row.installationId.length > 0;
  const activation = bindingRecorded && requestInstant(row.activatedAt) !== null ? 'Activation recorded'
    : bindingRecorded ? 'Binding recorded' : 'Activation unknown';
  const expires = requestInstant(row.expiresAt);
  if (row.issuerLicenseStatus === 'revoked') return {
    kind: 'revoked', license: 'Revocation recorded', activation,
    detail: 'Review the access request for the license history. An offline server may still hold the previous license.', tone: 'warning',
  };
  if (row.state === 'closed') return {
    kind: 'closed', license: 'Access closed', activation,
    detail: 'Review the closure in Access Requests.', tone: '',
  };
  if (row.previewRolloverAvailable === true && bindingRecorded) return {
    kind: 'rollover', license: 'Preview license eligible', activation,
    detail: 'Issuer verification passed for this preview license. Review the confirmed rollover action in Access Requests.', tone: 'warning',
  };
  if (row.issuerLicenseStatus === 'verified' && bindingRecorded && expires !== null) return {
    kind: expires <= now ? 'expired' : 'current',
    license: expires <= now ? 'License expired' : 'Current license', activation,
    detail: 'The issuer verified the saved license and its installation binding. For live operation, check local Server Admin.',
    tone: expires <= now ? 'warning' : 'success',
  };
  const unverifiedBinding = bindingRecorded && (row.issuerLicenseStatus == null || row.issuerLicenseStatus === 'unverified');
  return {
    kind: unverifiedBinding ? 'unverified-binding' : 'unavailable',
    license: unverifiedBinding ? 'Unverified license binding' : 'License status unknown', activation,
    detail: bindingRecorded ? 'Verify the issuer and installation details before choosing any rollover or replacement.'
      : 'The available record does not establish whether a server activated.', tone: '',
  };
}

export function requestNextStep(row, now = Date.now()) {
  const passed = value => {
    const at = requestInstant(value);
    return at !== null && at <= now;
  };
  if (row.state === 'rejected') return { detail: 'Review the decline record if the requester follows up.' };
  if (row.state === 'closed') return row.installationId && row.replacementRevocationAvailable
    ? { action: 'revocation', detail: 'If the old server is reachable, have its operator apply the signed revocation there.' }
    : { detail: 'Review the closure record if the requester follows up.' };
  if (row.archivedAt) return { action: 'unarchive', detail: 'Restore this record to the inbox if it needs review.' };
  if (row.state === 'requested') return row.plan === 'support'
    ? { detail: 'Review the requester’s message to decide how to respond.' }
    : { action: 'approve', detail: 'Review the request and confirm the vault user limit before approving.' };
  if (row.state === 'trial_pending') return { detail: 'Review the checkout status before advising the customer to install.' };
  if (row.state !== 'approved') return { detail: 'Refresh the record and verify its status before making changes.' };
  if (passed(row.expiresAt) || passed(row.entitlementExpiresAt)) return {
    detail: 'Review the entitlement or billing before suggesting a fresh install. Replacement keeps the original expiry.',
  };
  if (row.replacementRequest && !row.replacementReady) return {
    action: 'replace-installation', detail: 'Review the requested installation ID and confirm that the old server is retired before issuing the replacement.',
  };
  if (row.previewRolloverAvailable) return {
    action: 'preview-rollover', detail: 'The issuer verified preview eligibility. Review the old binding and confirm retirement before beginning fresh setup.',
  };
  if (row.replacementReady) return {
    action: row.canPreviewInvitation ? 'invitation' : undefined,
    detail: 'Direct the customer to fresh setup with the existing expiry and limits. Recovery of old vault data requires the original backup and identity.',
  };
  if (row.installationId || row.activatedAt != null || row.retiredInstallations?.length) return {
    detail: row.issuerLicenseStatus === 'unverified' || !row.installationId
      ? 'Verify the issuer and installation history before changing a binding.'
      : 'Ask the server operator to check the installed license and setup progress in local Server Admin.',
  };
  if (row.setupLinkRecorded || row.setupLinkIssuedAt != null) return {
    detail: row.setupLinkSuperseded || passed(row.setupLinkExpiresAt)
      ? 'Ask the customer to generate a fresh installer setup link from Downloads and setup in Manage.'
      : 'Ask the customer to continue in the installer on their server computer. Activation will appear here after the issuer binds the license.',
  };
  if (row.canPreviewInvitation) return passed(row.linkExpiresAt)
    ? { action: 'extend-link', detail: 'Review whether to extend the existing invitation or replace its URL before sharing it again.' }
    : { action: 'invitation', detail: 'Review the invitation and its delivery status. The customer can then open Downloads and setup.' };
  return { detail: 'Direct the customer to the approved access record in Manage when downloads are available.' };
}


export function hasInstallationEvidence(row) {
  return Boolean(row.installationId || row.activatedAt != null || row.activationEvidence === 'recorded'
    || row.replacementReady || row.replacementRequest || row.replacementCount > 0
    || row.retiredInstallationId || row.retiredInstallations?.length);
}

export const billingNeedsAttention = row => ['failed', 'on_hold', 'past_due', 'checkout_pending'].includes(row.billingStatus);

const requestGuidance = new Map([
  ['review', 'Review the requested plan and organization before approving or declining.'],
  ['overdue-review', 'These requests have waited at least 48 hours. Start with the oldest, then confirm the customer still needs access.'],
  ['bounced', 'The invitation bounced. Confirm the address with the requester using an established contact method before trying again.'],
  ['uncertain', 'Submission is pending or delivery is unconfirmed. Check existing delivery activity before resending to avoid duplicate invitations.'],
  ['manual', 'These invitations need manual delivery. Confirm the recipient and expiry before privately sharing the existing invitation.'],
  ['expired-link', 'The invitation has expired. Verify who should have access before renewing or replacing it. Do not share the expired link.'],
  ['invitation', 'Review link validity and the previous delivery result before any resend. Provider acceptance does not confirm inbox delivery.'],
  ['replacement', 'Confirm the intended server and review previous license bindings before authorizing a replacement.'],
  ['unactivated', 'Activation is unreported. Confirm whether the customer has completed setup before asking them to repeat it.'],
]);

export function requestQueueGuidance(key, simulated = false) {
  const explanation = requestGuidance.get(key) ?? '';
  const notice = simulated ? 'Email simulation is enabled. Delivery results here do not confirm customer contact.' : '';
  return [notice, explanation].filter(Boolean).join(' ');
}

export function followUpFilter(surface) {
  const reasons = [
    ...(surface === 'requests' ? [['review', 'Request review'], ['invitation', 'Invitation follow-up'],
      ['overdue-review', 'Waiting 48 hours or more'],
      ['bounced', 'Invitation bounced'],
      ['uncertain', 'Check delivery before resend'],
      ['manual', 'Manual delivery'],
      ['expired-link', 'Expired invitation link']] : []),
    ...(surface === 'subscriptions' ? [['billing', 'Billing issue']] : []),
    ['replacement', 'Replacement'],
    ['rollover', 'Verified preview rollover'],
    ['expiry', 'Expired access or license'],
    ['revoked', 'Revocation recorded'],
    ['unverified-binding', 'Unverified binding'],
    ['unavailable', 'Details unavailable'],
    ...(surface === 'licenses' ? [] : [['unactivated', 'Awaiting activation']]),
  ];
  return {
    reasons,
    guidance: surface === 'requests' ? requestQueueGuidance : undefined,
    // Queueing alone does not signal a failure. Preserve the distinction
    // between inspection before a resend and a required operator action.
    needsAttention(matches) {
      return [...matches].some(reason => !['unactivated', 'uncertain'].includes(reason));
    },
    classify(row, now) {
      const installation = subscriptionInstallation(row, now);
      const expired = value => {
        const at = requestInstant(value);
        return at !== null && at <= now;
      };
      const matches = new Set();
      if (surface === 'requests') {
        if (row.state === 'requested' || row.state === 'trial_pending') matches.add('review');
        const received = requestInstant(row.receivedAt);
        if (matches.has('review') && received !== null && now - received >= 48 * 3600000) {
          matches.add('overdue-review');
        }
        if (row.state === 'approved' && row.kind !== 'development' && !hasInstallationEvidence(row)) {
          if (row.canPreviewInvitation && expired(row.linkExpiresAt)) matches.add('expired-link');
          if (row.emailState === 'bounced') matches.add('bounced');
          if (['unknown', 'unconfirmed', 'sending', 'claimed', 'queued'].includes(row.emailState)) {
            matches.add('uncertain');
          }
          if (row.canPreviewInvitation && requestInstant(row.linkExpiresAt) > now &&
              (['suppressed', 'limited'].includes(row.emailState) ||
                row.emailState === 'not_sent' && row.canSendEmail === false)) {
            matches.add('manual');
          }
        }
        if (row.state === 'approved' && !hasInstallationEvidence(row)
          && (row.setupLinkSuperseded || expired(row.setupLinkExpiresAt)
            || row.canPreviewInvitation && (expired(row.linkExpiresAt)
              || ['bounced', 'unknown', 'unconfirmed', 'limited', 'expired'].includes(row.emailState)))) matches.add('invitation');
      }
      if (surface === 'subscriptions' && billingNeedsAttention(row)) matches.add('billing');
      if (['replacement', 'retired'].includes(installation.kind)) matches.add('replacement');
      if (['rollover', 'unverified-binding', 'revoked'].includes(installation.kind)) matches.add(installation.kind);
      if (row.state === 'approved' && (expired(row.expiresAt) || expired(row.entitlementExpiresAt))) matches.add('expiry');
      if (row.state === 'approved' && installation.kind === 'unavailable') matches.add('unavailable');
      if (row.state === 'approved' && installation.kind === 'unactivated') matches.add('unactivated');
      return matches;
    },
  };
}

export function requestAge(value, now = Date.now()) {
  const at = requestInstant(value);
  if (at === null || !Number.isFinite(now)) return 'Age unavailable';
  const elapsed = now - at;
  if (elapsed < 0) return 'Check received time';
  if (elapsed < 60000) return 'Just received';
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? ' day ago' : ' days ago');
}

export function requestTriage(requests, now = Date.now()) {
  const filter = followUpFilter('requests');
  const queues = [
    ['overdue-review', 'Waiting 48h'],
    ['bounced', 'Bounced'],
    ['uncertain', 'Check delivery'],
    ['manual', 'Manual delivery'],
    ['expired-link', 'Expired links'],
  ].map(([key, label]) => ({ key, label, count: 0 }));
  const customers = requests.filter(row => !row.archivedAt && row.kind !== 'development');
  let outstanding = 0;
  for (const row of customers) {
    const reasons = filter.classify(row, now);
    let included = false;
    for (const queue of queues) {
      if (!reasons.has(queue.key)) continue;
      included = true;
      queue.count++;
    }
    if (included) outstanding++;
  }
  return { outstanding, queues };
}
