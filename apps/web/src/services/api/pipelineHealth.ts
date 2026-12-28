// Mirrors docs/level2-investigation-contract.md: GET /api/v1/pipeline/health.
export const PIPELINE_HEALTH_ENDPOINT = '/api/v1/pipeline/health';

export type PipelineProbeStatus = 'healthy' | 'unhealthy' | 'unavailable';

export interface PipelineOutboxHealth {
  pending_count: number;
  oldest_pending_age_seconds: number | null;
  failed_count: number;
}

export interface PipelineProjectionsHealth {
  total_shipments: number;
  projected_shipments: number;
  latest_projected_at: string | null;
}

export interface RedisConsumerDetail {
  name: string;
  pending: number | null;
  idle_ms: number | null;
}

export interface PipelineRedisConsumerGroupHealth {
  scope: 'consumer_group_wide';
  status: 'available' | 'unavailable';
  stream: string;
  consumer_group: string;
  pending_entries: number | null;
  lag: number | null;
  consumers: number | null;
  consumer_details?: RedisConsumerDetail[];
  error: string | null;
}

export interface PipelineComponentProbe {
  status: PipelineProbeStatus;
  http_status: number | null;
  latency_ms: number | null;
  error: string | null;
  last_projected_at?: string | null;
  last_published_at?: string | null;
  failures_total: number | null;
  last_error_category: string | null;
}

export interface PipelineHealthResponse {
  observed_at: string;
  outbox: PipelineOutboxHealth;
  projections: PipelineProjectionsHealth;
  redis_consumer_group: PipelineRedisConsumerGroupHealth;
  worker_probe: PipelineComponentProbe;
  publisher_probe: PipelineComponentProbe;
}

export type PipelineHealthErrorKind =
  | 'not_available'
  | 'unavailable'
  | 'timeout'
  | 'unreachable'
  | 'invalid_response'
  | 'aborted';

export type PipelineHealthFetchResult =
  | { ok: true; data: PipelineHealthResponse; checkedAt: Date }
  | {
      ok: false;
      kind: PipelineHealthErrorKind;
      statusCode?: number;
      errorCode?: string;
      message: string;
      checkedAt: Date;
    };

const UTC_ISO_RE = /(Z|[+-]\d{2}:\d{2})$/i;
const VALID_PROBE_STATUSES = new Set<string>(['healthy', 'unhealthy', 'unavailable']);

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

function isNullableNonNegInt(value: unknown): value is number | null {
  return value === null || isNonNegInt(value);
}

function isNullableNonNegNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}

function parseOutbox(value: unknown): PipelineOutboxHealth | null {
  if (!isRecord(value)) return null;
  if (
    !isNonNegInt(value.pending_count) ||
    !isNullableNonNegNumber(value.oldest_pending_age_seconds ?? null) ||
    !isNonNegInt(value.failed_count)
  ) {
    return null;
  }
  return {
    pending_count: value.pending_count,
    oldest_pending_age_seconds: (value.oldest_pending_age_seconds ?? null) as number | null,
    failed_count: value.failed_count,
  };
}

function parseProjections(value: unknown): PipelineProjectionsHealth | null {
  if (!isRecord(value)) return null;
  if (
    !isNonNegInt(value.total_shipments) ||
    !isNonNegInt(value.projected_shipments) ||
    !isNullableUtcTimestamp(value.latest_projected_at ?? null)
  ) {
    return null;
  }
  return {
    total_shipments: value.total_shipments,
    projected_shipments: value.projected_shipments,
    latest_projected_at: (value.latest_projected_at ?? null) as string | null,
  };
}

function parseConsumerDetails(value: unknown): RedisConsumerDetail[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return undefined;
  const details: RedisConsumerDetail[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isNonEmptyString(item.name) ||
      !isNullableNonNegInt(item.pending ?? null) ||
      !isNullableNonNegInt(item.idle_ms ?? null)
    ) {
      return undefined;
    }
    details.push({
      name: item.name,
      pending: (item.pending ?? null) as number | null,
      idle_ms: (item.idle_ms ?? null) as number | null,
    });
  }
  return details;
}

function parseRedisGroup(value: unknown): PipelineRedisConsumerGroupHealth | null {
  if (!isRecord(value)) return null;
  if (
    value.scope !== 'consumer_group_wide' ||
    (value.status !== 'available' && value.status !== 'unavailable') ||
    !isNonEmptyString(value.stream) ||
    !isNonEmptyString(value.consumer_group) ||
    !isNullableNonNegInt(value.pending_entries ?? null) ||
    !isNullableNonNegInt(value.lag ?? null) ||
    !isNullableNonNegInt(value.consumers ?? null) ||
    !isNullableString(value.error ?? null)
  ) {
    return null;
  }
  if (value.consumer_details !== undefined) {
    const parsedDetails = parseConsumerDetails(value.consumer_details);
    if (!parsedDetails) return null;
    return {
      scope: 'consumer_group_wide',
      status: value.status,
      stream: value.stream,
      consumer_group: value.consumer_group,
      pending_entries: (value.pending_entries ?? null) as number | null,
      lag: (value.lag ?? null) as number | null,
      consumers: (value.consumers ?? null) as number | null,
      consumer_details: parsedDetails,
      error: (value.error ?? null) as string | null,
    };
  }
  return {
    scope: 'consumer_group_wide',
    status: value.status,
    stream: value.stream,
    consumer_group: value.consumer_group,
    pending_entries: (value.pending_entries ?? null) as number | null,
    lag: (value.lag ?? null) as number | null,
    consumers: (value.consumers ?? null) as number | null,
    error: (value.error ?? null) as string | null,
  };
}

function parseProbe(value: unknown): PipelineComponentProbe | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.status !== 'string' ||
    !VALID_PROBE_STATUSES.has(value.status) ||
    (value.http_status !== null &&
      value.http_status !== undefined &&
      (typeof value.http_status !== 'number' || !Number.isInteger(value.http_status))) ||
    !isNullableNonNegNumber(value.latency_ms ?? null) ||
    !isNullableString(value.error ?? null) ||
    !isNullableNonNegInt(value.failures_total ?? null) ||
    !isNullableString(value.last_error_category ?? null)
  ) {
    return null;
  }
  if (
    value.last_projected_at !== undefined &&
    !isNullableUtcTimestamp(value.last_projected_at)
  ) {
    return null;
  }
  if (
    value.last_published_at !== undefined &&
    !isNullableUtcTimestamp(value.last_published_at)
  ) {
    return null;
  }
  return {
    status: value.status as PipelineProbeStatus,
    http_status: (value.http_status ?? null) as number | null,
    latency_ms: (value.latency_ms ?? null) as number | null,
    error: (value.error ?? null) as string | null,
    ...(value.last_projected_at !== undefined
      ? { last_projected_at: value.last_projected_at as string | null }
      : {}),
    ...(value.last_published_at !== undefined
      ? { last_published_at: value.last_published_at as string | null }
      : {}),
    failures_total: (value.failures_total ?? null) as number | null,
    last_error_category: (value.last_error_category ?? null) as string | null,
  };
}

export function parsePipelineHealthResponse(value: unknown): PipelineHealthResponse | null {
  if (!isRecord(value) || !isValidUtcTimestamp(value.observed_at)) return null;
  const outbox = parseOutbox(value.outbox);
  const projections = parseProjections(value.projections);
  const redisConsumerGroup = parseRedisGroup(value.redis_consumer_group);
  const workerProbe = parseProbe(value.worker_probe);
  const publisherProbe = parseProbe(value.publisher_probe);
  if (!outbox || !projections || !redisConsumerGroup || !workerProbe || !publisherProbe) {
    return null;
  }
  return {
    observed_at: value.observed_at,
    outbox,
    projections,
    redis_consumer_group: redisConsumerGroup,
    worker_probe: workerProbe,
    publisher_probe: publisherProbe,
  };
}

export async function fetchPipelineHealth(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PipelineHealthFetchResult> {
  const timeoutMs = options?.timeoutMs ?? 8000;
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
        message: 'Pipeline health check was cancelled.',
        checkedAt: new Date(),
      };
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(PIPELINE_HEALTH_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    const checkedAt = new Date();
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }

    if (response.status === 200) {
      const data = parsePipelineHealthResponse(payload);
      if (!data) {
        return {
          ok: false,
          kind: 'invalid_response',
          statusCode: 200,
          message: 'Pipeline health response did not match the expected contract.',
          checkedAt,
        };
      }
      return { ok: true, data, checkedAt };
    }

    const errorCode =
      isRecord(payload) && typeof payload.error_code === 'string'
        ? payload.error_code.slice(0, 64)
        : undefined;
    const detail =
      isRecord(payload) && typeof payload.detail === 'string' && payload.detail.trim()
        ? payload.detail.trim().slice(0, 200)
        : undefined;

    if (response.status === 404) {
      return {
        ok: false,
        kind: 'not_available',
        statusCode: 404,
        errorCode,
        message: 'Pipeline health endpoint is not exposed by the connected backend.',
        checkedAt,
      };
    }

    return {
      ok: false,
      kind: 'unavailable',
      statusCode: response.status,
      errorCode,
      message: detail ?? `Pipeline health returned HTTP ${response.status}.`,
      checkedAt,
    };
  } catch {
    if (callerAborted) {
      return {
        ok: false,
        kind: 'aborted',
        message: 'Pipeline health check was cancelled.',
        checkedAt: new Date(),
      };
    }
    return {
      ok: false,
      kind: timedOut ? 'timeout' : 'unreachable',
      message: timedOut
        ? 'Timed out reading pipeline health.'
        : 'Could not reach the pipeline health endpoint.',
      checkedAt: new Date(),
    };
  } finally {
    window.clearTimeout(timerId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}
