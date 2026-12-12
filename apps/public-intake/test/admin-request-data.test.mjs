import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRequestTimes, requestInstant, requestJourney, requestNextStep, subscriptionInstallation, followUpFilter, hasInstallationEvidence } from '../../../admin-website/request-data.mjs';

const at = '2026-11-09T15:00:00.000Z';
const later = '2026-11-09T16:00:00.000Z';

test('request instants support canonical and legacy wire forms with chronological ordering', () => {
  const epoch = Date.parse(at);
  for (const value of [epoch, String(epoch), at, '2026-11-09T10:00:00-05:00', '2026-11-09T15:00Z']) assert.equal(requestInstant(value), epoch);
  for (const value of [null, false, '', 'n/a', '2026-02-30T01:00Z', '2026-01-01', '2026-11-09T15:00:00', 9e15, {}, 1.5]) assert.equal(requestInstant(value), null);
  for (const direction of [1, -1]) {
    const ordered = [later, null, String(epoch), 'broken'].sort((a, b) => compareRequestTimes(a, b, direction));
    assert.deepEqual(ordered, [...(direction === 1 ? [String(epoch), later] : [later, String(epoch)]), null, 'broken']);
  }
});

test('journey reports separate evidence, keeps unrecorded steps out, and handles alternate states', () => {
  const pending = { state: 'requested', receivedAt: at };
  assert.equal(requestJourney(pending).label, 'Request received');
  const approved = { ...pending, state: 'approved', approvedAt: later };
  assert.equal(requestJourney(approved).label, 'Approved');
  const linked = { ...approved, setupLinkRecorded: true, setupLinkIssuedAt: later, canPreviewInvitation: true };
  assert.equal(requestJourney(linked).label, 'Setup link issued');
  assert.deepEqual(requestJourney(linked).events.map(e => e.label), [
    'Request received', 'Access approved', 'Installer setup link issued', 'Access invitation issued',
  ]);
  assert.equal(requestJourney({ ...linked, setupLinkExpiresAt: later }, Date.parse(later)).label, 'Setup link expired');
  const bound = { ...linked, installationId: 'synthetic', activatedAt: later };
  assert.equal(requestJourney(bound).label, 'License activated');
  assert.equal(requestJourney({ ...bound, activatedAt: 'bad' }).label, 'Activation details incomplete');
  assert.equal(requestJourney({ ...bound, state: 'closed', closedAt: later }).label, 'Closed');
  assert.equal(requestJourney({ ...pending, state: 'rejected' }).label, 'Declined');
  assert.equal(requestJourney({ ...bound, expiresAt: later }, Date.parse(later)).label, 'License expired');
  assert.equal(requestJourney({ ...bound, installationId: null, replacementReady: true }).label, 'Retired · replacement pending');
  assert.ok(requestJourney({ ...bound, retiredInstallations: [{ retiredAt: later, replacedAt: later }] }).events.some(e => e.label === 'Replacement license activated'));
});

test('billing entitlement is independent from activation, verified licenses, and unknown states', () => {
  const paid = { billingStatus: 'active', issuerLicenseStatus: 'none', activationEvidence: 'none' };
  assert.equal(subscriptionInstallation(paid).activation, 'No server activated');
  assert.match(subscriptionInstallation(paid).detail, /No rollover is needed/);
  const bound = { ...paid, activationEvidence: 'recorded', installationId: 'synthetic', activatedAt: at, expiresAt: later };
  assert.equal(subscriptionInstallation(bound).license, 'License status unknown');
  assert.equal(subscriptionInstallation({ ...bound, issuerLicenseStatus: 'verified' }, Date.parse(at)).license, 'Current license');
  assert.equal(subscriptionInstallation({ ...bound, issuerLicenseStatus: 'verified' }, Date.parse(later)).license, 'License expired');
  assert.equal(subscriptionInstallation({ ...bound, previewRolloverAvailable: true }).license, 'Preview license eligible');
  assert.equal(subscriptionInstallation({ ...bound, replacementReady: true }).activation, 'Replacement pending');
  assert.equal(subscriptionInstallation({ ...bound, installationId: null, retiredInstallations: [{}] }).activation, 'Installation retired');
  assert.equal(subscriptionInstallation({ billingStatus: 'active' }).activation, 'Activation unknown');
});


test('operator guidance offers the existing applicable action with conservative fallbacks', () => {
  const approved = { state: 'approved' };
  const now = Date.parse(later);
  assert.equal(requestNextStep({ state: 'requested', plan: 'commercial' }, now).action, 'approve');
  assert.equal(requestNextStep({ ...approved, canPreviewInvitation: true, linkExpiresAt: at }, now).action, 'extend-link');
  assert.match(requestNextStep({ ...approved, setupLinkRecorded: true, setupLinkSuperseded: true }, now).detail, /generate a fresh/);
  assert.equal(requestNextStep({ ...approved, replacementRequest: {} }, now).action, 'replace-installation');
  assert.equal(requestNextStep({ ...approved, previewRolloverAvailable: true }, now).action, 'preview-rollover');
  assert.equal(requestNextStep({ ...approved, replacementReady: true, canPreviewInvitation: true }, now).action, 'invitation');
  assert.equal(requestNextStep({ ...approved, replacementReady: true, canPreviewInvitation: true, expiresAt: at }, now).action, undefined);
  assert.match(requestNextStep({ ...approved, installationId: 'fixture', issuerLicenseStatus: 'unverified' }, now).detail, /Verify the issuer/);
});


test('follow-up distinguishes open requests, activation, issuer verification and missing evidence', () => {
  const active = { state: 'approved', billingStatus: 'active' };
  const now = Date.parse(later);
  const unactivated = { ...active, issuerLicenseStatus: 'none', activationEvidence: 'none' };
  const legacy = { ...active, installationId: 'existing', issuerLicenseStatus: 'unverified' };
  const classify = (surface, row) => [...followUpFilter(surface).classify(row, now)];
  assert.deepEqual(classify('requests', { state: 'requested' }), ['review']);
  assert.deepEqual(classify('subscriptions', unactivated), ['unactivated']);
  assert.deepEqual(classify('subscriptions', active), ['unavailable']);
  assert.deepEqual(classify('subscriptions', legacy), ['unverified-binding']);
  assert.deepEqual(classify('subscriptions', { ...legacy, issuerLicenseStatus: undefined }), ['unverified-binding']);
  assert.deepEqual(classify('subscriptions', { ...legacy, previewRolloverAvailable: true, billingStatus: 'past_due' }), ['billing', 'rollover']);
  assert.deepEqual(classify('requests', { ...unactivated, setupLinkIssuedAt: at, setupLinkExpiresAt: at }), ['invitation', 'unactivated']);
  assert.deepEqual(classify('licenses', { ...active, replacementReady: true, expiresAt: at }), ['replacement', 'expiry']);
  assert.equal(hasInstallationEvidence(unactivated), false);
  assert.equal(hasInstallationEvidence({ ...active, activationEvidence: 'recorded' }), true);
  assert.equal(hasInstallationEvidence(legacy), true);
  assert.equal(subscriptionInstallation({ ...active, expiresAt: later, issuerLicenseStatus: 'verified' }, now).kind, 'unavailable');
});
