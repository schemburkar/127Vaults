import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRequests, billingModeLabel } from '../../admin-website/request-data.mjs';
test('admin rows retain test billing mode and read only billing-linked records', async () => {
  const calls=[];
  const result=await loadRequests(async path => { calls.push(path); return {ok:true,json:async()=>path==='/api/access-admin/requests'?{requests:[{id:'test',billingStatus:'active'},{id:'pending',state:'requested'}]}:{mode:'test_mode'}}; });
  assert.equal(billingModeLabel(result.requests[0]),'Dodo test mode');
  assert.equal(billingModeLabel(result.requests[1]),'Billing mode unverified');
  assert.deepEqual(calls,['/api/access-admin/requests','/api/access-admin/billing/test']);
});
test('unavailable billing details are shown as unverified instead of live', async () => {
  const result=await loadRequests(async path=>({ok:path==='/api/access-admin/requests',json:async()=>({requests:[{id:'x',billingStatus:'active'}]})}));
  assert.equal(billingModeLabel(result.requests[0]),'Billing mode unverified');
});

test('request summary carries billing metadata without per-customer billing reads',async()=>{
 const rows=[{id:'customer',billingStatus:'active',billingMode:'live_mode',billingPaidThrough:'2027-01-01T00:00:00Z'}];let calls=0;
 const data=await loadRequests(async()=>{calls++;return{ok:true,json:async()=>({requests:rows})};});
 assert.equal(calls,1);assert.equal(data.requests[0].billingMode,'live_mode');assert.equal(data.requests[0].billingDetails.paidThrough,rows[0].billingPaidThrough);
});

test('request follow-up distinguishes delivery outcomes, stale reviews and expired links', async () => {
  const { followUpFilter } = await import('../../admin-website/request-data.mjs');
  const now = Date.UTC(2026, 11, 12);
  const age = 48 * 3600000;
  const base = { state: 'approved', kind: 'trial', canPreviewInvitation: true,
    linkExpiresAt: new Date(now + 10000).toISOString() };
  const classify = (fields, surface = 'requests') => followUpFilter(surface).classify({ ...base, ...fields }, now);
  assert.ok(classify({ state: 'requested', receivedAt: now - age }).has('overdue-review'));
  assert.ok(classify({ state: 'trial_pending', receivedAt: String(now - age) }).has('overdue-review'));
  for (const receivedAt of [undefined, null, 'invalid', now - age + 1, now + 1]) {
    assert.ok(!classify({ state: 'requested', receivedAt }).has('overdue-review'));
  }
  assert.ok(classify({ emailState: 'bounced' }).has('bounced'));
  assert.ok(!classify({ emailState: 'bounced', kind: 'development' }).has('bounced'));
  assert.ok(!classify({ emailState: 'bounced' }, 'subscriptions').has('bounced'));
  for (const emailState of ['sending', 'claimed', 'unknown', 'unconfirmed', 'queued']) {
    assert.ok(classify({ emailState }).has('uncertain'));
  }
  for (const emailState of ['not_sent', 'accepted', 'bounced']) {
    assert.ok(!classify({ emailState }).has('uncertain'));
  }
  assert.ok(classify({ emailState: 'limited' }).has('manual'));
  assert.ok(classify({ emailState: 'suppressed' }).has('manual'));
  assert.ok(classify({ emailState: 'not_sent', canSendEmail: false }).has('manual'));
  assert.ok(!classify({ emailState: 'not_sent', canSendEmail: true }).has('manual'));
  const expired = classify({ emailState: 'limited', linkExpiresAt: now });
  assert.ok(expired.has('expired-link'));
  assert.ok(!expired.has('manual'));
  assert.ok(!classify({ linkExpiresAt: now, installationId: 'already-installed' }).has('expired-link'));
});

test('delivery review helps staff avoid duplicate sends without treating simulation as real', async () => {
  const { requestQueueGuidance } = await import('../../admin-website/request-data.mjs');
  assert.equal(requestQueueGuidance('all'), '');
  assert.equal(requestQueueGuidance('<unknown>'), '');
  assert.match(requestQueueGuidance('all', true), /simulation/);
  assert.match(requestQueueGuidance('uncertain'), /duplicate/);
  assert.match(requestQueueGuidance('manual'), /recipient and expiry/);
  assert.match(requestQueueGuidance('expired-link'), /Do not share/);
  assert.match(requestQueueGuidance('bounced', true), /simulation.*bounced/);
});

test('triage totals count a request once even when two queues apply', async () => {
  const { requestTriage, requestAge } = await import('../../admin-website/request-data.mjs');
  const now = Date.UTC(2026, 11, 12);
  const day = 86400000;
  const pending = { state: 'requested', receivedAt: now - 2 * day };
  const bounce = { state: 'approved', canPreviewInvitation: true, linkExpiresAt: now - day, emailState: 'bounced' };
  const summary = requestTriage([
    pending, bounce, { ...bounce, archivedAt: now }, { ...pending, kind: 'development' },
    { ...pending, receivedAt: now - 1000 }, { state: 'closed' },
  ], now);
  assert.equal(summary.outstanding, 2);
  assert.deepEqual(summary.queues.map(row => row.count), [1, 1, 0, 0, 1]);
  assert.equal(requestAge(now - day, now), '1 day ago');
  assert.equal(requestAge(now - 2 * day, now), '2 days ago');
  assert.equal(requestAge(String(now - 3600000), now), '1 hour ago');
  assert.equal(requestAge(now - 60000, now), '1 min ago');
  assert.equal(requestAge(now, now), 'Just received');
  assert.equal(requestAge(now + 1, now), 'Check received time');
  assert.equal(requestAge('malformed', now), 'Age unavailable');
});

test('only actual invitation links require expiry review and delivery queues are informational', async () => {
  const { followUpFilter } = await import('../../admin-website/request-data.mjs');
  const filter = followUpFilter('requests');
  const now = Date.UTC(2026, 11, 12);
  const row = { state: 'approved', kind: 'personal-purchase', linkExpiresAt: now - 1000,
    emailState: 'not_sent', canPreviewInvitation: false, canSendEmail: false };
  assert.ok(!filter.classify(row, now).has('expired-link'));
  assert.ok(!filter.classify(row, now).has('manual'));
  assert.ok(!filter.needsAttention(new Set(['uncertain', 'unactivated'])));
  assert.ok(filter.needsAttention(new Set(['invitation', 'uncertain'])));
  assert.ok(filter.needsAttention(new Set(['bounced'])));
});
