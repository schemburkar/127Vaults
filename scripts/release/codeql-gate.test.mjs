import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewCodeql } from './codeql-gate.mjs';

test('publication requires successful exact-source scans for every language and reviewed findings', () => {
  const revision = 'a'.repeat(40);
  const analyses = ['actions', 'c-cpp', 'javascript-typescript', 'rust'].map(language => ({
    commit_sha: revision, category: `/language:${language}`, tool: { name: 'CodeQL' }, error: '',
  }));
  assert.equal(reviewCodeql(revision, analyses, []).status, 'passed');
  assert.throws(() => reviewCodeql('b'.repeat(40), analyses, []), /exact release source/);
  assert.throws(() => reviewCodeql(revision, analyses.slice(1), []), /actions/);
  assert.throws(() => reviewCodeql(revision, analyses.map(row => ({ ...row, error: 'failed' })), []));
  assert.throws(() => reviewCodeql(revision, analyses, [{ number: 1 }]), /findings/);
});
