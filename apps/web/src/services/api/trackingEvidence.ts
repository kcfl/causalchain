// Mirrors PR #6 contract: GET /api/v1/tracking/{tracking_id}/evidence (docs/tracking-evidence.md).
import {
  SHIPMENT_EVENT_TYPES,
  TRACKING_ENDPOINT_BASE,
  validateTrackingId,
  type ShipmentEventType,
} from './tracking';

export type OutboxStatus = 'PENDING' | 'PUBLISHED' | 'FAILED';
export type RedisGroupError = 'not_configured' | 'timeout' | 'group_not_found' | 'unavailable';

export interface OutboxEvidence {
  outbox_id: string;
  status: OutboxStatus;
  created_at: string;
  published_at: string | null;
  attempt_count: number;
  stream_message_id: string | null;
  last_error: string | null;
}

export interface AcceptedEventEvidence {
  event_id: string;
  sequence: number;
  event_type: ShipmentEventType;
  facility_id: string;
  correlation_id: string;
  occurred_at: string;
  ingested_at: string;
  outbox: OutboxEvidence | null;
}

export interface ProjectionEvidence {
  event_id: string;
  sequence: number;
  event_type: ShipmentEventType;
  facility_id: string;
  correlation_id: string;
  occurred_at: string;
  ingested_at: string;
  projected_at: string;
}

export interface EvidenceComparison {
  accepted_sequence: number | null;
  projected_sequence: number | null;
  projection_lag_events: number | null;
  projection_caught_up: boolean | null;
}

export interface RedisConsumerGroupEvidence {
  scope: 'consumer_group_wide';
  status: 'available' | 'unavailable';
  stream: string;
  consumer_group: string;
  pending_entries: number | null;
  lag: number | null;
  consumers: number | null;
  error: RedisGroupError | null;
}

export interface TrackingEvidenceResponse {
  tracking_id: string;
  shipment_id: string;
  observed_at: string;
  accepted: AcceptedEventEvidence | null;
  projection: ProjectionEvidence | null;
  comparison: EvidenceComparison;
  redis_consumer_group: RedisConsumerGroupEvidence;
}

export type EvidenceErrorKind =
  | 'invalid_input'
  | 'not_found'
  | 'unavailable'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response'
  | 'aborted';

export type TrackingEvidenceFetchResult =
  | { ok: true; data: TrackingEvidenceResponse; checkedAt: Date }
  | {
      ok: false;
      kind: EvidenceErrorKind;
      statusCode?: number;
      errorCode?: string;
      message: string;
      checkedAt: Date;
    };

const VALID_EVENT_TYPES = new Set<string>(SHIPMENT_EVENT_TYPES);
const VALID_OUTBOX_STATUSES = new Set<string>(['PENDING', 'PUBLISHED', 'FAILED']);
const VALID_REDIS_ERRORS = new Set<string>([
  'not_configured',
  'timeout',
  'group_not_found',
  'unavailable',
]);
const UTC_ISO_RE = /(Z|[+-]\d{2}:\d{2})$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isValidUtcTimestamp(value: unknown): value is string {
  return typeof value === 'string' && UTC_ISO_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function isNullableUtcTimestamp(value: unknown): value is string | null {
  return value === null || isValidUtcTimestamp(value);
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNullableNonNegInt(value: unknown): value is number | null {
  return value === null || isNonNegInt(value);
}

function isNullablePosInt(value: unknown): value is number | null {
  return value === null || isPosInt(value);
}

function isOutboxEvidence(value: unknown): value is OutboxEvidence {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.outbox_id) &&
    typeof value.status === 'string' &&
    VALID_OUTBOX_STATUSES.has(value.status) &&
    isValidUtcTimestamp(value.created_at) &&
    isNullableUtcTimestamp(value.published_at) &&
    isNonNegInt(value.attempt_count) &&
    isNullableString(value.stream_message_id) &&
    isNullableString(value.last_error)
  );
}

function isAcceptedEventEvidence(value: unknown): value is AcceptedEventEvidence {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.event_id) &&
    isPosInt(value.sequence) &&
    typeof value.event_type === 'string' &&
    VALID_EVENT_TYPES.has(value.event_type) &&
    isNonEmptyString(value.facility_id) &&
    isNonEmptyString(value.correlation_id) &&
    isValidUtcTimestamp(value.occurred_at) &&
    isValidUtcTimestamp(value.ingested_at) &&
    (value.outbox === null || isOutboxEvidence(value.outbox))
  );
}

function isProjectionEvidence(value: unknown): value is ProjectionEvidence {
  if (!isRecord(value)) return false;
  return (
    isNonEmptyString(value.event_id) &&
    isPosInt(value.sequence) &&
    typeof value.event_type === 'string' &&
    VALID_EVENT_TYPES.has(value.event_type) &&
    isNonEmptyString(value.facility_id) &&
    isNonEmptyString(value.correlation_id) &&
    isValidUtcTimestamp(value.occurred_at) &&
    isValidUtcTimestamp(value.ingested_at) &&
    isValidUtcTimestamp(value.projected_at)
  );
}

function isEvidenceComparison(value: unknown): value is EvidenceComparison {
  if (!isRecord(value)) return false;
  return (
    isNullablePosInt(value.accepted_sequence) &&
    isNullablePosInt(value.projected_sequence) &&
    isNullableNonNegInt(value.projection_lag_events) &&
    (value.projection_caught_up === null || typeof value.projection_caught_up === 'boolean')
  );
}

function isRedisConsumerGroupEvidence(value: unknown): value is RedisConsumerGroupEvidence {
  if (!isRecord(value)) return false;
  if (value.scope !== 'consumer_group_wide') return false;
  if (value.status !== 'available' && value.status !== 'unavailable') return false;
  if (!isNonEmptyString(value.stream) || !isNonEmptyString(value.consumer_group)) return false;
  if (
    !isNullableNonNegInt(value.pending_entries) ||
    !isNullableNonNegInt(value.lag) ||
    !isNullableNonNegInt(value.consumers)
  ) {
    return false;
  }
  if (
    value.error !== null &&
    (typeof value.error !== 'string' || !VALID_REDIS_ERRORS.has(value.error))
  ) {
    return false;
  }
  return true;
}

export function parseTrackingEvidenceResponse(value: unknown): TrackingEvidenceResponse | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.tracking_id) ||
    !isNonEmptyString(value.shipment_id) ||
    !isValidUtcTimestamp(value.observed_at)
  ) {
    return null;
  }
  if (value.accepted !== null && !isAcceptedEventEvidence(value.accepted)) return null;
  if (value.projection !== null && !isProjectionEvidence(value.projection)) return null;
  if (!isEvidenceComparison(value.comparison)) return null;
  if (!isRedisConsumerGroupEvidence(value.redis_consumer_group)) return null;

  return {
    tracking_id: value.tracking_id,
    shipment_id: value.shipment_id,
    observed_at: value.observed_at,
    accepted: value.accepted,
    projection: value.projection,
    comparison: value.comparison,
    redis_consumer_group: value.redis_consumer_group,
  };
}

function readSanitizedApiError(payload: unknown): { detail?: string; errorCode?: string } {
  if (!isRecord(payload)) return {};
  const errorCode =
    typeof payload.error_code === 'string' && payload.error_code.length <= 64
      ? payload.error_code
      : undefined;
  const detail =
    typeof payload.detail === 'string' && payload.detail.trim().length > 0
      ? payload.detail.trim().slice(0, 200)
      : undefined;
  return { detail, errorCode };
}

export async function fetchTrackingEvidence(
  trackingId: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<TrackingEvidenceFetchResult> {
  const checkedAt = new Date();
  const validation = validateTrackingId(trackingId);
  if (!validation.ok) {
    return {
      ok: false,
      kind: 'invalid_input',
      statusCode: 422,
      errorCode: 'INVALID_INPUT',
      message: validation.message,
      checkedAt,
    };
  }

  const timeoutMs = options?.timeoutMs ?? 4500;
  const controller = new AbortController();
  let timedOut = false;
  let callerAborted = false;

  const timerId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => {
    callerAborted = true;
    controller.abort();
  };

  if (options?.signal) {
    if (options.signal.aborted) {
      window.clearTimeout(timerId);
      return {
        ok: false,
        kind: 'aborted',
        message: 'Evidence request was cancelled.',
        checkedAt,
      };
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(
      `${TRACKING_ENDPOINT_BASE}/${encodeURIComponent(validation.value)}/evidence`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      },
    );

    const observedAt = new Date();
    let payload: unknown = null;
    let parsedJson = false;
    try {
      payload = await response.json();
      parsedJson = true;
    } catch {
      payload = null;
    }

    if (response.status === 200) {
      const data = parsedJson ? parseTrackingEvidenceResponse(payload) : null;
      if (!data || data.tracking_id !== validation.value) {
        return {
          ok: false,
          kind: 'invalid_response',
          statusCode: 200,
          message: 'Evidence response did not match the expected contract.',
          checkedAt: observedAt,
        };
      }
      return { ok: true, data, checkedAt: observedAt };
    }

    const { detail, errorCode } = readSanitizedApiError(payload);

    if (response.status === 404) {
      return {
        ok: false,
        kind: 'not_found',
        statusCode: 404,
        errorCode: errorCode ?? 'NOT_FOUND',
        message: detail ?? `No shipment found with tracking ID ${validation.value}.`,
        checkedAt: observedAt,
      };
    }

    if (response.status === 422) {
      return {
        ok: false,
        kind: 'invalid_input',
        statusCode: 422,
        errorCode: errorCode ?? 'INVALID_INPUT',
        message: detail ?? 'The tracking ID was rejected by the evidence API.',
        checkedAt: observedAt,
      };
    }

    if (response.status === 503) {
      return {
        ok: false,
        kind: 'unavailable',
        statusCode: 503,
        errorCode: errorCode ?? 'DATABASE_UNAVAILABLE',
        message: detail ?? 'Tracking evidence is temporarily unavailable.',
        checkedAt: observedAt,
      };
    }

    if (response.status >= 502 && response.status <= 504) {
      return {
        ok: false,
        kind: 'unreachable',
        statusCode: response.status,
        message: 'Local API proxy could not reach the evidence service.',
        checkedAt: observedAt,
      };
    }

    return {
      ok: false,
      kind: 'unavailable',
      statusCode: response.status,
      errorCode,
      message: detail ?? `Evidence API returned HTTP ${response.status}.`,
      checkedAt: observedAt,
    };
  } catch {
    if (callerAborted) {
      return {
        ok: false,
        kind: 'aborted',
        message: 'Evidence request was cancelled.',
        checkedAt: new Date(),
      };
    }
    return {
      ok: false,
      kind: timedOut ? 'timeout' : 'unreachable',
      message: timedOut
        ? 'Timed out waiting for the evidence API to respond.'
        : 'Could not reach the evidence API.',
      checkedAt: new Date(),
    };
  } finally {
    window.clearTimeout(timerId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}

export type EvidenceFindingTone = 'healthy' | 'lagging' | 'incomplete';

export interface EvidenceFinding {
  tone: EvidenceFindingTone;
  badge: string;
  headline: string;
  workerNote: string;
}

/** Derive strictly evidence-backed statements; never infer lag from event age or stop state without direct proof. */
export function describeEvidenceFinding(evidence: TrackingEvidenceResponse): EvidenceFinding {
  const { accepted, projection, comparison, redis_consumer_group: redisGroup } = evidence;

  const groupLagNote =
    redisGroup.status === 'available' &&
    redisGroup.pending_entries === 0 &&
    redisGroup.lag !== null &&
    redisGroup.lag > 0
      ? ` Consumer group reports ${redisGroup.lag} undelivered stream ${
          redisGroup.lag === 1 ? 'entry' : 'entries'
        } and 0 pending entries (group-wide).`
      : '';

  const workerNote =
    redisGroup.status === 'available' && redisGroup.consumers === 0
      ? 'Consumer group reports 0 registered consumers on this stream (direct Redis observation; group-wide).'
      : `No direct worker liveness observation is included in this endpoint. Redis consumer-group counts are group-wide and cannot prove whether this shipment is blocked by a stopped worker.${groupLagNote}`;

  if (accepted === null) {
    return {
      tone: 'incomplete',
      badge: 'Incomplete evidence',
      headline: 'Latest accepted scan evidence is unavailable.',
      workerNote,
    };
  }

  if (comparison.projection_caught_up === true) {
    return {
      tone: 'healthy',
      badge: 'Caught up',
      headline: `Projection matches accepted scan ${accepted.sequence}.`,
      workerNote:
        redisGroup.status === 'available' && redisGroup.consumers === 0
          ? 'Consumer group currently reports 0 registered consumers on this stream (group-wide).'
          : 'No projection lag is present for this shipment.',
    };
  }

  if (comparison.projection_caught_up === false) {
    const outbox = accepted.outbox;
    const trackingClause = projection
      ? `Tracking currently shows scan ${projection.sequence}.`
      : 'Tracking has not projected a scan yet.';
    const badge = projection ? 'Projection lagging' : 'Awaiting first projection';

    if (outbox?.status === 'PUBLISHED') {
      return {
        tone: 'lagging',
        badge,
        headline: `Scan ${accepted.sequence} was accepted and published. ${trackingClause}`,
        workerNote,
      };
    }
    if (outbox?.status === 'PENDING') {
      return {
        tone: 'lagging',
        badge,
        headline: `Scan ${accepted.sequence} was accepted; outbox publication is pending. ${trackingClause}`,
        workerNote,
      };
    }
    if (outbox?.status === 'FAILED') {
      return {
        tone: 'lagging',
        badge,
        headline: `Scan ${accepted.sequence} was accepted; outbox publication failed (${outbox.last_error ?? 'error recorded'}). ${trackingClause}`,
        workerNote,
      };
    }
    return {
      tone: 'incomplete',
      badge,
      headline: `Scan ${accepted.sequence} was accepted; outbox publication evidence is unavailable. ${trackingClause}`,
      workerNote,
    };
  }

  return {
    tone: 'incomplete',
    badge: 'Incomplete evidence',
    headline: 'Accepted and projected sequence comparison is incomplete.',
    workerNote,
  };
}
