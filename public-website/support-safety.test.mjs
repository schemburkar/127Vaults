import assert from 'node:assert/strict';
import test from 'node:test';
import { supportWarning } from './support-safety.mjs';

test('support warns on recognizable private data without reflecting any input', () => {
  const examples = [
    '127V-I1-' + 'A'.repeat(43),
    'https://manage.example.invalid/trial?open=1#' + 'a'.repeat(64) + '.' + 'b'.repeat(43),
    'https://example.invalid/join#private-fixture',
    'https://example.invalid/setup?ticket=private-fixture',
    'Master password: private-fixture',
    'accountSecret=private-fixture',
    'OTP 123 456',
    'Sign-in code: 123456',
    '123-456',
    '-----BEGIN PRIVATE KEY-----',
    'otpauth://totp/example',
  ];
  for (const value of examples) {
    const warning = supportWarning(value);
    assert.ok(warning);
    assert.doesNotMatch(warning, /private-fixture|123|example\.invalid/);
  }
  for (const value of [null, {}, false, 'x'.repeat(301)]) assert.ok(supportWarning(value));
});

test('support preserves ordinary questions and invoice references', () => {
  for (const value of [
    'My password stopped working after a change.',
    'Invoice 123456 was paid on Monday.',
    'I did not receive the verification code.',
    'https://127vaults.com/setup-guide#server',
    'My private invitation link expired. Could you help?',
    'x'.repeat(300), '',
  ]) assert.equal(supportWarning(value), '');
});
