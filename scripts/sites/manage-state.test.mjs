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
