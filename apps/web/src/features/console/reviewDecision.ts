// Local-only human review decisions pending backend persistence contract from Laptop B.
export const REVIEW_DECISION_STORAGE_KEY = 'causalchain.reviewDecisions.v1';

export type ReviewDecisionStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'revision_requested';

export interface LocalReviewDecision {
  decision: ReviewDecisionStatus;
  comment: string;
  decidedAt: string | null;
  persistence: 'local_only';
  trackingId: string;
  investigationId: string;
}

const VALID_DECISIONS = new Set<string>([
  'pending',
  'approved',
  'rejected',
  'revision_requested',
]);

export function makeReviewDecisionKey(trackingId: string, investigationId: string): string {
  return `${trackingId}::${investigationId}`;
}

export function createPendingReviewDecision(
  trackingId: string,
  investigationId: string,
): LocalReviewDecision {
  return {
    decision: 'pending',
    comment: '',
    decidedAt: null,
    persistence: 'local_only',
    trackingId,
    investigationId,
  };
}

export function formatReviewDecisionLabel(status: ReviewDecisionStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending review';
    case 'approved':
      return 'Approved recommendation';
    case 'rejected':
      return 'Rejected recommendation';
    case 'revision_requested':
      return 'Revision requested';
  }
}

export function decisionRequiresComment(status: ReviewDecisionStatus): boolean {
  return status === 'rejected' || status === 'revision_requested';
}

export function isValidReviewDecision(entry: LocalReviewDecision): boolean {
  return (
    entry.persistence === 'local_only' &&
    VALID_DECISIONS.has(entry.decision) &&
    typeof entry.comment === 'string' &&
    (!decisionRequiresComment(entry.decision) || entry.comment.trim().length > 0) &&
    (entry.decision === 'pending'
      ? entry.decidedAt === null
      : typeof entry.decidedAt === 'string' && Number.isFinite(Date.parse(entry.decidedAt)))
  );
}

function readAllStoredDecisions(): Record<string, LocalReviewDecision> {
  try {
    const raw = window.localStorage.getItem(REVIEW_DECISION_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, LocalReviewDecision>;
  } catch {
    return {};
  }
}

export function isApprovalAllowed(params: {
  schemaVersion: '1' | '2';
  recommendationStatus: 'proposed' | 'withheld' | null;
  hasRecommendation: boolean;
}): boolean {
  if (params.schemaVersion === '1') return true;
  return params.recommendationStatus === 'proposed' && params.hasRecommendation;
}

export function loadLocalReviewDecision(
  trackingId: string,
  investigationId: string,
  options?: { allowApproved?: boolean },
): LocalReviewDecision {
  const fallback = createPendingReviewDecision(trackingId, investigationId);
  if (typeof window === 'undefined') return fallback;
  const entry = readAllStoredDecisions()[makeReviewDecisionKey(trackingId, investigationId)];
  if (!entry || typeof entry !== 'object') return fallback;
  if (
    entry.trackingId !== trackingId ||
    entry.investigationId !== investigationId ||
    !isValidReviewDecision(entry)
  ) {
    return fallback;
  }
  if (options?.allowApproved === false && entry.decision === 'approved') {
    return fallback;
  }
  return {
    decision: entry.decision as ReviewDecisionStatus,
    comment: entry.comment,
    decidedAt: entry.decidedAt,
    persistence: 'local_only',
    trackingId,
    investigationId,
  };
}

export function saveLocalReviewDecision(
  record: LocalReviewDecision,
  options?: { allowApproved?: boolean },
): boolean {
  if (
    !isValidReviewDecision(record) ||
    (options?.allowApproved === false && record.decision === 'approved')
  ) {
    return false;
  }
  if (typeof window === 'undefined') return false;
  try {
    const existing = readAllStoredDecisions();
    const key = makeReviewDecisionKey(record.trackingId, record.investigationId);
    if (record.decision === 'pending' && record.comment.trim() === '' && record.decidedAt === null) {
      delete existing[key];
    } else {
      existing[key] = { ...record, persistence: 'local_only' };
    }
    window.localStorage.setItem(REVIEW_DECISION_STORAGE_KEY, JSON.stringify(existing));
    return true;
  } catch {
    return false;
  }
}
