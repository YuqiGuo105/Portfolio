import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeEvidence, linkedInProfile, screeningLabel, screeningRank } from '../src/lib/referral/rubric.mjs';
import { AI_NOTE } from './referral-fixtures.mjs';

const profileUrl = 'https://www.linkedin.com/in/alex-example';
const assessment = changes => ({ ...structuredClone(AI_NOTE.assessment), ...changes });
const none = () => ({ score: 0, meetsBar: false, reason: 'No evidence.', evidence: [], links: [] });
const strong = score => ({ score, meetsBar: true, reason: 'Substantive professional evidence.', evidence: ['Resume p.1: specific work and results.'], links: ['https://github.com/example/project'], support: { ownership: [0], depth: [0], impact: [0] } });

test('59 does not pass and 60 does, without adding other paths', () => {
  for (const score of [59, 60, 80, 100]) {
    const grade = gradeEvidence(assessment({ employer: none(), openSource: strong(score) }));
    assert.equal(grade.score, score); assert.equal(grade.passed, score >= 60);
    assert.deepEqual(grade.qualifiedPaths, score >= 60 ? ['openSource'] : []);
  }
  const weak = { ...strong(59), meetsBar: false };
  const grade = gradeEvidence({ employer: weak, openSource: weak, contests: { ...weak, links: ['https://leetcode.com/u/example'] } }, { profileUrl });
  assert.equal(grade.score, 59); assert.equal(grade.passed, false);
});

test('each alternative can pass alone; the employer path stands on the résumé, and the owner can take it away', () => {
  const employer = assessment({ employer: strong(88), openSource: none() });
  const open = gradeEvidence(employer, { profileUrl });
  assert.equal(open.score, 88); assert.deepEqual(open.qualifiedPaths, ['employer']); assert.equal(open.criteria.employer.check, 'unchecked');
  assert.equal(gradeEvidence(employer).passed, true, 'the résumé is the evidence; a LinkedIn link is optional');
  const badge = { confirmed: true, profileUrl, checkedBy: 'owner', checkedAt: '2026-11-16T12:00:00Z' };
  assert.equal(gradeEvidence(employer, { profileUrl, badge }).criteria.employer.check, 'verified');
  // A confirmation for another profile, or without an owner, verifies nothing but takes nothing away.
  for (const partial of [{ confirmed: true }, { ...badge, profileUrl: 'https://www.linkedin.com/in/another' }]) {
    const grade = gradeEvidence(employer, { profileUrl, badge: partial });
    assert.equal(grade.passed, true); assert.equal(grade.criteria.employer.check, 'unchecked');
  }
  const refused = gradeEvidence(employer, { profileUrl, badge: { ...badge, confirmed: false } });
  assert.equal(refused.passed, false); assert.equal(refused.score, 59); assert.equal(refused.criteria.employer.pendingBadge, true);
  const contest = gradeEvidence(assessment({ employer: none(), openSource: none(), contests: { ...strong(85), links: ['https://leetcode.com/u/example'] } }));
  assert.equal(contest.score, 85); assert.deepEqual(contest.qualifiedPaths, ['contests']);
});

test('no evidence, no reference, a weak assessment or unsafe URLs cannot qualify', () => {
  for (const patch of [{ evidence: [] }, { links: [] }, { meetsBar: false }, { links: ['javascript:alert(1)', 'https://user:pass@example.com'] }]) {
    const grade = gradeEvidence(assessment({ employer: none(), openSource: { ...strong(99), ...patch } }));
    assert.equal(grade.passed, false); assert.ok(grade.score < 60);
  }
  const grade = gradeEvidence(assessment({ openSource: none(), contests: { ...strong(99), links: ['https://leetcode.com.evil.test/u/example'] } }));
  assert.equal(grade.passed, false);
  assert.equal(gradeEvidence(assessment(), { blocked: true }).passed, false);
});

test('LinkedIn verification accepts member profiles, not lookalikes, OAuth or company pages', () => {
  assert.equal(linkedInProfile(profileUrl), profileUrl);
  for (const url of ['https://linkedin.com.evil.test/in/example', 'https://www.linkedin.com/company/example', 'http://www.linkedin.com/in/example', 'https://www.linkedin.com/oauth/v2/authorization', 'https://example.com/in/user']) assert.equal(linkedInProfile(url), null);
});

test('old job-fit scores are never relabelled as passing the new policy', () => {
  const legacy = { source: 'ai', fit: 100, recommendation: 'strong' };
  assert.equal(screeningRank(legacy), -1);
  assert.equal(screeningLabel(legacy), 'Previous scoring policy - screen again');
  assert.equal(screeningLabel({ source: 'ai', ...gradeEvidence(assessment()) }), 'Evidence meets bar · 82/100');
  assert.equal(screeningLabel({ source: 'rules' }), 'Not AI-screened');
  assert.equal(screeningRank({ source: 'ai', rubric: 'evidence-v2', score: 65, passed: true }), -1);
});

test('routine work cannot be promoted to a strong score by a generous model', () => {
  const routine = { ...strong(85), support: { ownership: [0], depth: [], impact: [] } };
  const grade = gradeEvidence(assessment({ employer: routine, openSource: none() }));
  assert.equal(grade.score, 54); assert.equal(grade.passed, false); assert.equal(grade.humanReviewRequired, true);
  assert.equal(grade.criteria.employer.scoreCap, 54);
  const goodScore = gradeEvidence(assessment({ employer: { ...routine, score: 50 }, openSource: none() }));
  assert.equal(goodScore.score, 50, 'the cap is not a replacement or a target score');
  assert.equal(gradeEvidence(assessment({ employer: { ...routine, support: { ownership: [0], depth: [0], impact: [] } }, openSource: none() })).score, 59);
  assert.equal(gradeEvidence(assessment({ employer: { ...routine, support: {} }, openSource: none() })).score, 39);
});

test('unsupported citation indices cannot unlock a high band; public metadata cannot replace depth', () => {
  for (const indices of [[-1], [3], [1.5], ['0'], [true], [null], [99]]) {
    const item = { ...strong(95), support: { ownership: [0], depth: indices, impact: [0] } };
    const grade = gradeEvidence(assessment({ openSource: item }), { verification: { openSource: 'verified' } });
    assert.equal(grade.score, 54); assert.equal(grade.passed, false);
  }
  const emptyQuote = { ...strong(95), evidence: ['', 'Specific contribution.'], support: { ownership: [1], depth: [0], impact: [1] } };
  const grade = gradeEvidence(assessment({ openSource: emptyQuote }));
  assert.equal(grade.score, 54); assert.deepEqual(grade.criteria.openSource.support.ownership, [0]);
  const regraded = gradeEvidence(grade.criteria);
  assert.equal(regraded.score, 54, 'owner badge regrading retains the evidence cap');
});
