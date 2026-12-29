// Mirrors shared Phase 3 contract: GET /api/v1/tracking/{tracking_id}.
export const TRACKING_ENDPOINT_BASE = '/api/v1/tracking';

export const TRACKING_ID_RE = /^[A-Z0-9][A-Z0-9_-]{2,63}$/;

export const SHIPMENT_EVENT_TYPES = [
  'SHIPMENT_CREATED',
  'PICKED_UP',
  'ARRIVED_AT_FACILITY',
  'DEPARTED_FACILITY',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_EXCEPTION',
] as const;

export type ShipmentEventType = (typeof SHIPMENT_EVENT_TYPES)[number];

const VALID_EVENT_TYPES = new Set<string>(SHIPMENT_EVENT_TYPES);
const UTC_ISO_RE = /(Z|[+-]\d{2}:\d{2})$/i;

export interface TrackingEvent {
  event_id: string;
  sequence: number;
  event_type: ShipmentEventType;
  facility_id: string;
  occurred_at: string;
  ingested_at?: string | null;
  projected_at: string;
}

export interface TrackingResponse {
  tracking_id: string;
  origin_facility: string;
  destination_facility: string;
  current_status: ShipmentEventType;
  current_facility: string;
  last_sequence: number;
  last_event_at: string;
  last_ingested_at?: string | null;
  last_projected_at: string;
  events: TrackingEvent[];
}

export interface TrackingProcessingResponse {
  tracking_id: string;
  status: 'PROCESSING';
}

export type TrackingErrorKind =
  | 'invalid_input'
  | 'not_found'
  | 'unavailable'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response'
  | 'aborted';

export type TrackingFetchResult =
  | { ok: true; kind: 'ready'; data: TrackingResponse; checkedAt: Date }
  | { ok: true; kind: 'processing'; data: TrackingProcessingResponse; checkedAt: Date }
  | {
      ok: false;
      kind: TrackingErrorKind;
      statusCode?: number;
      errorCode?: string;
      message: string;
      checkedAt: Date;
    };

export function validateTrackingId(
  raw: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const cleaned = raw.trim();
  if (!cleaned) {
    return { ok: false, message: 'Enter a tracking ID to look up projected shipment updates.' };
  }
  if (!TRACKING_ID_RE.test(cleaned)) {
    return {
      ok: false,
      message: 'Tracking ID must be 3–64 uppercase letters, numbers, hyphens, or underscores.',
    };
  }
  return { ok: true, value: cleaned };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidUtcTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    UTC_ISO_RE.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isOptionalUtcTimestamp(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || isValidUtcTimestamp(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isTrackingEvent(value: unknown): value is TrackingEvent {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.event_id)) return false;
  if (typeof value.sequence !== 'number' || !Number.isInteger(value.sequence) || value.sequence < 1) {
    return false;
  }
  if (typeof value.event_type !== 'string' || !VALID_EVENT_TYPES.has(value.event_type)) {
    return false;
  }
  if (!isNonEmptyString(value.facility_id)) return false;
  if (!isValidUtcTimestamp(value.occurred_at)) return false;
  if (!isOptionalUtcTimestamp(value.ingested_at)) return false;
  if (!isValidUtcTimestamp(value.projected_at)) return false;
  return true;
}

export function isTrackingProcessingResponse(
  value: unknown,
): value is TrackingProcessingResponse {
  if (!isRecord(value)) return false;
  return isNonEmptyString(value.tracking_id) && value.status === 'PROCESSING';
}

export function parseTrackingResponse(value: unknown): TrackingResponse | null {
  if (!isRecord(value)) return null;
  if (
    !isNonEmptyString(value.tracking_id) ||
    !isNonEmptyString(value.origin_facility) ||
    !isNonEmptyString(value.destination_facility) ||
    !isNonEmptyString(value.current_facility)
  ) {
    return null;
  }
  if (
    typeof value.current_status !== 'string' ||
    !VALID_EVENT_TYPES.has(value.current_status)
  ) {
    return null;
  }
  if (
    typeof value.last_sequence !== 'number' ||
    !Number.isInteger(value.last_sequence) ||
    value.last_sequence < 1
  ) {
    return null;
  }
  if (!isValidUtcTimestamp(value.last_event_at)) return null;
  if (!isOptionalUtcTimestamp(value.last_ingested_at)) return null;
  if (!isValidUtcTimestamp(value.last_projected_at)) return null;
  if (!Array.isArray(value.events) || value.events.length === 0) return null;

  const seenSequences = new Set<number>();
  const events: TrackingEvent[] = [];
  for (const item of value.events) {
    if (!isTrackingEvent(item)) return null;
    if (seenSequences.has(item.sequence)) return null;
    seenSequences.add(item.sequence);
    events.push(item);
  }

  events.sort((a, b) => a.sequence - b.sequence);
  return {
    tracking_id: value.tracking_id,
    origin_facility: value.origin_facility,
    destination_facility: value.destination_facility,
    current_status: value.current_status as ShipmentEventType,
    current_facility: value.current_facility,
    last_sequence: value.last_sequence,
    last_event_at: value.last_event_at,
    ...(value.last_ingested_at !== undefined ? { last_ingested_at: value.last_ingested_at } : {}),
    last_projected_at: value.last_projected_at,
    events,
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

export async function fetchTracking(
  trackingId: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<TrackingFetchResult> {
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
        message: 'Tracking request was cancelled.',
        checkedAt,
      };
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(
      `${TRACKING_ENDPOINT_BASE}/${encodeURIComponent(validation.value)}`,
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
      const data = parsedJson ? parseTrackingResponse(payload) : null;
      if (!data || data.tracking_id !== validation.value) {
        return {
          ok: false,
          kind: 'invalid_response',
          statusCode: 200,
          message: 'Tracking response did not match the expected contract.',
          checkedAt: observedAt,
        };
      }
      return { ok: true, kind: 'ready', data, checkedAt: observedAt };
    }

    if (response.status === 202) {
      if (
        !parsedJson ||
        !isTrackingProcessingResponse(payload) ||
        payload.tracking_id !== validation.value
      ) {
        return {
          ok: false,
          kind: 'invalid_response',
          statusCode: 202,
          message: 'Processing response did not match the expected contract.',
          checkedAt: observedAt,
        };
      }
      return { ok: true, kind: 'processing', data: payload, checkedAt: observedAt };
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
        message: detail ?? 'The tracking ID was rejected by the tracking API.',
        checkedAt: observedAt,
      };
    }

    if (response.status === 503) {
      return {
        ok: false,
        kind: 'unavailable',
        statusCode: 503,
        errorCode: errorCode ?? 'DATABASE_UNAVAILABLE',
        message: detail ?? 'Tracking data is temporarily unavailable.',
        checkedAt: observedAt,
      };
    }

    if (response.status >= 502 && response.status <= 504) {
      return {
        ok: false,
        kind: 'unreachable',
        statusCode: response.status,
        message: 'Local API proxy could not reach the tracking service.',
        checkedAt: observedAt,
      };
    }

    return {
      ok: false,
      kind: 'unavailable',
      statusCode: response.status,
      errorCode,
      message: detail ?? `Tracking API returned HTTP ${response.status}.`,
      checkedAt: observedAt,
    };
  } catch {
    if (callerAborted) {
      return {
        ok: false,
        kind: 'aborted',
        message: 'Tracking request was cancelled.',
        checkedAt: new Date(),
      };
    }
    return {
      ok: false,
      kind: timedOut ? 'timeout' : 'unreachable',
      message: timedOut
        ? 'Timed out waiting for the tracking API to respond.'
        : 'Could not reach the tracking API.',
      checkedAt: new Date(),
    };
  } finally {
    window.clearTimeout(timerId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}

const EVENT_LABELS: Record<ShipmentEventType, string> = {
  SHIPMENT_CREATED: 'Shipment created',
  PICKED_UP: 'Picked up',
  ARRIVED_AT_FACILITY: 'Arrived at facility',
  DEPARTED_FACILITY: 'Departed facility',
  IN_TRANSIT: 'In transit',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  DELIVERY_EXCEPTION: 'Delivery exception',
};

export function formatEventLabel(type: ShipmentEventType): string {
  return EVENT_LABELS[type];
}
