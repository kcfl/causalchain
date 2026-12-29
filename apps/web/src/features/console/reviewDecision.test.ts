import { beforeEach, describe, expect, it } from 'vitest';
import {
  REVIEW_DECISION_STORAGE_KEY,
  decisionRequiresComment,
  loadLocalReviewDecision,
  saveLocalReviewDecision,
} from './reviewDecision';

beforeEach(() => {
  window.localStorage.clear();
});

describe('reviewDecision local storage', () => {
  it('defaults to pending local_only when nothing is stored and isolates by trackingId + investigationId', () => {
    expect(loadLocalReviewDecision('CC-A', 'inv-1')).toEqual({
      decision: 'pending',
      comment: '',
      decidedAt: null,
      persistence: 'local_only',
      trackingId: 'CC-A',
      investigationId: 'inv-1',
    });

    const saved = saveLocalReviewDecision({
      decision: 'approved',
      comment: 'Verified evidence timestamps.',
      decidedAt: '2026-12-28T10:00:00Z',
      persistence: 'local_only',
      trackingId: 'CC-A',
      investigationId: 'inv-1',
    });
    expect(saved).toBe(true);

    expect(loadLocalReviewDecision('CC-A', 'inv-1')).toMatchObject({
      decision: 'approved',
      comment: 'Verified evidence timestamps.',
      persistence: 'local_only',
    });
    expect(loadLocalReviewDecision('CC-B', 'inv-1').decision).toBe('pending');
    expect(loadLocalReviewDecision('CC-A', 'inv-2').decision).toBe('pending');
  });

  it('requires reviewer comments for rejected and revision_requested', () => {
    expect(decisionRequiresComment('approved')).toBe(false);
    expect(decisionRequiresComment('pending')).toBe(false);
    expect(decisionRequiresComment('rejected')).toBe(true);
    expect(decisionRequiresComment('revision_requested')).toBe(true);
  });

  it.each([
    { decision: 'approved', decidedAt: null },
    { decision: 'approved', decidedAt: 'invalid' },
    { decision: 'rejected', decidedAt: '2026-12-28T10:00:00Z' },
    { decision: 'revision_requested', decidedAt: '2026-12-28T10:00:00Z' },
  ] as const)('ignores incomplete $decision decisions on load and save', (fields) => {
    const record = {
      ...loadLocalReviewDecision('CC-A', 'inv-1'),
      ...fields,
      comment: ' ',
    };
    window.localStorage.setItem(
      REVIEW_DECISION_STORAGE_KEY,
      JSON.stringify({ 'CC-A::inv-1': record }),
    );
    expect(loadLocalReviewDecision('CC-A', 'inv-1').decision).toBe('pending');
    expect(saveLocalReviewDecision(record)).toBe(false);
  });

  it('falls back to pending if localStorage contains corrupt JSON or mismatched keys', () => {
    window.localStorage.setItem(REVIEW_DECISION_STORAGE_KEY, '{bad json');
    expect(loadLocalReviewDecision('CC-A', 'inv-1').decision).toBe('pending');

    window.localStorage.setItem(
      REVIEW_DECISION_STORAGE_KEY,
      JSON.stringify({
        'CC-A::inv-1': {
          decision: 'approved',
          comment: 'Stolen',
          decidedAt: '2026-12-28T10:00:00Z',
          persistence: 'local_only',
          trackingId: 'CC-OTHER',
          investigationId: 'inv-1',
        },
      }),
    );
    expect(loadLocalReviewDecision('CC-A', 'inv-1').decision).toBe('pending');
  });

  it('blocks loading or saving approved decisions when allowApproved is false', () => {
    saveLocalReviewDecision({
      decision: 'approved',
      comment: 'Stale approval.',
      decidedAt: '2026-12-28T10:00:00Z',
      persistence: 'local_only',
      trackingId: 'CC-WITHHELD',
      investigationId: 'inv-w-1',
    });
    expect(
      loadLocalReviewDecision('CC-WITHHELD', 'inv-w-1', { allowApproved: false }).decision,
    ).toBe('pending');
    expect(
      saveLocalReviewDecision(
        {
          decision: 'approved',
          comment: 'Should fail.',
          decidedAt: '2026-12-28T10:01:00Z',
          persistence: 'local_only',
          trackingId: 'CC-WITHHELD',
          investigationId: 'inv-w-2',
        },
        { allowApproved: false },
      ),
    ).toBe(false);
  });

  it('removes empty pending entries on reset', () => {
    saveLocalReviewDecision({
      decision: 'rejected',
      comment: 'Insufficient logs.',
      decidedAt: '2026-12-28T10:00:00Z',
      persistence: 'local_only',
      trackingId: 'CC-A',
      investigationId: 'inv-1',
    });
    saveLocalReviewDecision({
      decision: 'pending',
      comment: '',
      decidedAt: null,
      persistence: 'local_only',
      trackingId: 'CC-A',
      investigationId: 'inv-1',
    });
    expect(loadLocalReviewDecision('CC-A', 'inv-1').decision).toBe('pending');
    expect(JSON.parse(window.localStorage.getItem(REVIEW_DECISION_STORAGE_KEY) || '{}')).toEqual(
      {},
    );
  });
});
