import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assessAuthenticationReview,assertReviewedCheckout} from './authentication-review.mjs';
test('historical approval cannot cover modified or untracked current authentication code',()=>{
 const subject={sourceRevision:'a'.repeat(40),git:args=>{if(args[0]==='ls-files')return Buffer.from('docs/unrelated-note.md\n');return Buffer.from('');}};
 assert.doesNotThrow(()=>assertReviewedCheckout(subject));
 assert.throws(()=>assertReviewedCheckout({...subject,git:()=>Buffer.from('apps/web/src/new-authentication.mjs\n')}),/Commit and review/);
 assert.throws(()=>assertReviewedCheckout({...subject,git:args=>{if(args[0]==='diff')throw Error('dirty source');return Buffer.from('');}}),/differs from/);
});
test('review gate rejects absent, pending, stale, unresolved or undocumented approval; tests are not independent review',()=>{
 const subject={sourceRevision:'a'.repeat(40),sourceDigest:'b'.repeat(64)},report=Buffer.from('Deliberate synthetic reviewer report fixture; never production approval.');
 const record={schemaVersion:1,status:'approved',reviewType:'independent-cryptographic-and-application',sourceDigest:subject.sourceDigest,reviewer:'Synthetic reviewer',organization:'Fixture',unresolvedFindings:[],reportPath:'docs/security/reviews/test-only.md',reportSha256:createHash('sha256').update(report).digest('hex')};
 for(const value of [undefined,{...record,status:'pending'},{...record,sourceDigest:'c'.repeat(64)},{...record,reviewType:'unit-tests'},{...record,reviewer:''},{...record,reportPath:'../outside.md'},{...record,unresolvedFindings:['not fixed']}])assert.throws(()=>assessAuthenticationReview(value,subject,report),/pending|stale|incomplete/);
 assert.throws(()=>assessAuthenticationReview(record,subject,Buffer.from('changed report')));
 assert.equal(assessAuthenticationReview(record,subject,report).status,'approved');
});
