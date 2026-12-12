import test from 'node:test';
import assert from 'node:assert/strict';
import {availableManageViews, accountSummary, selectManageView, manageSetupStep, manageRecoveryStep} from '../../customer-website/manage-state.mjs';

test('invitation and installer sessions expose only their permitted account views', () => {
  for (const scope of ['invitation', 'installer']) {
    const value = {scope, requests: []};
    assert.deepEqual(availableManageViews(value), ['overview', 'subscriptions']);
    assert.equal(selectManageView('security', value), 'overview');
    assert.equal(selectManageView('plans', value), 'overview');
    assert.equal(selectManageView('subscriptions', value), 'subscriptions');
  }
  assert.deepEqual(availableManageViews({scope:'email', cloudUnavailable:true}), ['overview','subscriptions','cloud','security','plans']);
});

test('account totals distinguish live active access, pending purchases and unavailable Cloud', () => {
  const value = {requests:[
    {state:'approved',billingStatus:'active',billingMode:'live_mode'},
    {state:'approved',billingStatus:'active',billingMode:'test_mode'},
    {state:'purchase_pending',billingStatus:'active',billingMode:'live_mode'},
    {state:'approved',billingStatus:'cancelled'},
    {state:'approved'},
  ],cloudUnavailable:true};
  assert.deepEqual(accountSummary(value), {access:5,activeSubscriptions:1,cloud:null});
  assert.equal(accountSummary({...value,cloudUnavailable:false,cloudTenants:[{}]}).cloud,1);
});

 test('customer dates use an explicit month name',async()=>{const {formatManageDate}=await import('../../customer-website/manage-state.mjs');assert.equal(formatManageDate('2027-07-12T12:00:00Z'),'12 July 2027');assert.equal(formatManageDate('invalid'),'—');assert.equal(formatManageDate(null),'—');assert.deepEqual(availableManageViews({scope:'email',cloudTenants:[]}),['overview','subscriptions','security','plans']);});


test('overview points to the available setup path without claiming operation', () => {
  const approved = { state: 'approved', billingStatus: 'active' };
  assert.equal(manageSetupStep({ ...approved, setupAvailable: false }), null);
  assert.equal(manageSetupStep({ ...approved, state: 'purchase_pending' }), null);
  assert.equal(manageSetupStep(approved).label, 'Download installer');
  assert.equal(manageSetupStep({ ...approved, conversion: true }).label, 'Complete license conversion');
  assert.equal(manageSetupStep({ ...approved, replacementReady: true }).label, 'Set up the replacement');
  assert.match(manageSetupStep({ ...approved, installationId: 'fixture' }).detail, /check its operating status/);
  assert.equal(manageSetupStep({ ...approved, expiresAt: '2026-01-01' }, Date.parse('2026-01-02')).label, 'Review recovery options');
});


test('blocked downloads offer recovery only with installation evidence', () => {
  const row = { state: 'approved', setupAvailable: false, expiresAt: '2026-01-01' };
  assert.equal(manageRecoveryStep(row), null);
  assert.equal(manageRecoveryStep({ ...row, installationId: 'fixture', setupAvailable: true }), null);
  assert.match(manageRecoveryStep({ ...row, installationId: 'fixture' }, Date.parse('2026-01-02')).detail, /license term ended/);
  assert.equal(manageRecoveryStep({ ...row, replacementReady: true }).label, 'Open the recovery guide');
});

test('order search combines visible metadata and status without mutating account order', async () => {
  const { visibleOrders } = await import('../../customer-website/manage-state.mjs');
  const entries = [
    { search: 'personal ref ae123456', status: 'Active', end: null },
    { search: 'personal ref 98aabbbb', status: 'Active', end: '2026-12-20T00:00:00Z' },
    { search: 'commercial ref 98765432', status: 'Approved', end: '2026-12-14T12:34:00Z' },
    { search: 'personal ref 98aa1111', status: 'Payment pending', end: null },
  ];
  const filter = (query = '', status = '', sort = 'recent') => visibleOrders(entries, { query, status, sort });
  assert.deepEqual(filter(' 98aa  PERSONAL ', 'Active'), [entries[1]]);
  assert.deepEqual(filter('personal', 'Approved'), []);
  assert.deepEqual(filter('', '', 'end'), [entries[2], entries[1], entries[0], entries[3]]);
  assert.deepEqual(filter(), entries);
  assert.equal(entries[0].search, 'personal ref ae123456');
});

test('term reminders distinguish paid periods, expiry and scheduled cancellation', async () => {
  const { orderEnd, termReminder } = await import('../../customer-website/manage-state.mjs');
  const now = Date.UTC(2026, 11, 12);
  const day = 86400000;
  const end = new Date(now + 30 * day).toISOString();
  const row = { state: 'approved', expiresAt: end };
  assert.equal(orderEnd(row), end);
  assert.match(termReminder(row, now), /License expires/);
  assert.match(termReminder({ ...row, paidThrough: end }, now), /Current period ends/);
  assert.match(termReminder({ ...row, paidThrough: end, cancelAtPeriodEnd: true }, now), /Cancellation/);
  assert.equal(termReminder(row, now - 1), '');
  assert.equal(termReminder(row, now + 30 * day), '');
  assert.equal(termReminder({ ...row, billingMode: 'test_mode' }, now), '');
  assert.equal(termReminder({ ...row, state: 'closed' }, now), '');
  assert.equal(orderEnd({ ...row, state: 'purchase_pending' }), null);
  assert.equal(orderEnd({ ...row, expiresAt: 'invalid' }), null);
  assert.equal(orderEnd({}), null);
});

test('overview orders eligible upcoming terms by date without crossing the supplied scope', async () => {
  const { upcomingTerms } = await import('../../customer-website/manage-state.mjs');
  const now = Date.UTC(2026, 11, 12);
  const day = 86400000;
  const term = { state: 'approved', paidThrough: now + 20 * day, billingStatus: 'active' };
  const rows = [
    term,
    { ...term, paidThrough: now + 31 * day },
    { ...term, cancelAtPeriodEnd: true, paidThrough: now + 10 * day },
    { ...term, kind: 'development' },
    { ...term, billingMode: 'test_mode' },
    { ...term, billingStatus: 'refunded' },
    { ...term, state: 'requested' },
    { state: 'approved', expiresAt: new Date(now + day).toISOString() },
  ];
  const result = upcomingTerms(rows, now);
  assert.deepEqual(result.map(entry => entry.row), [rows[7], rows[2], rows[0]]);
  assert.deepEqual(result.map(entry => entry.cancellation), [false, true, false]);
  assert.match(result[0].label, /License expires/);
  assert.match(result[1].label, /Cancellation/);
  assert.match(result[2].label, /Current period ends/);
  assert.deepEqual(upcomingTerms([], now), []);
  assert.deepEqual(upcomingTerms([term], now).map(entry => entry.row), [term]);
});

test('calendar reminders use future UTC times, fresh IDs and no customer identifiers', async () => {
  const { reminderChoices, calendarReminder } = await import('../../customer-website/manage-state.mjs');
  const now = Date.UTC(2026, 11, 28, 10);
  const end = '2027-01-08T15:30:00+05:30';
  const day = 86400;
  assert.deepEqual(reminderChoices(end, now).map(row => row.seconds), [7 * day, day, 3600]);
  const event = calendarReminder(end, 7 * day, false, now);
  const second = calendarReminder(end, 7 * day, false, now);
  const named = calendarReminder(end, day, true, now);
  assert.notEqual(event, second);
  assert.match(event, /DTSTART:20270101T100000Z/);
  assert.match(event, /DTEND:20270101T101500Z/);
  assert.match(event, /CLASS:PRIVATE/);
  assert.match(event, /SUMMARY:Review account term/);
  assert.match(event, /BEGIN:VALARM/);
  assert.ok(event.endsWith('END:VCALENDAR\r\n'));
  assert.ok(event.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.doesNotMatch(event, /127 Vaults|https?:|ATTENDEE|ORGANIZER|LOCATION/i);
  assert.match(named, /SUMMARY:Review 127 Vaults access/);
  assert.match(named, /DTSTART:20270107T100000Z/);
});

test('calendar reminders reject invalid, elapsed and unrecognized choices', async () => {
  const { reminderChoices, calendarReminder } = await import('../../customer-website/manage-state.mjs');
  const now = Date.UTC(2026, 11, 12);
  const date = later => new Date(now + later).toISOString();
  for (const end of [null, false, {}, 'bad date', date(-1), date(3600000), date(31 * 86400000),
    date(2 * 86400000) + '\r\nATTENDEE:injected']) {
    assert.deepEqual(reminderChoices(end, now), []);
    assert.throws(() => calendarReminder(end, 3600, false, now));
  }
  assert.throws(() => calendarReminder(date(86400000), 86400, false, now));
  assert.throws(() => calendarReminder(date(86400000), -1, false, now));
  assert.throws(() => calendarReminder(date(86400000), '3600', false, now));
  assert.equal(reminderChoices(date(2 * 3600000), now).length, 1);
});
