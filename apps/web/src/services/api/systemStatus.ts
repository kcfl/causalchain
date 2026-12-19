// Contract mirrors services/api/app/health.py (SystemStatusResponse).
export type DependencyState = 'healthy' | 'unhealthy';
export type ErrorCode = 'not_configured' | 'timeout' | 'unavailable';

export interface DependencyCheck {
  status: DependencyState;
  latency_ms?: number | null;
  error?: ErrorCode | null;
}

export interface DependenciesStatus {
  postgres: DependencyCheck;
  redis: DependencyCheck;
}

export interface SystemStatusResponse {
  application: string;
  version: string;
  timestamp: string;
  ready: boolean;
  status: 'ready' | 'not_ready';
  uptime_seconds: number;
  dependencies: DependenciesStatus;
}

export type StatusFetchErrorKind =
  | 'timeout'
  | 'unreachable'
  | 'http_error'
  | 'invalid_response';

export type StatusFetchResult =
  | { ok: true; data: SystemStatusResponse; checkedAt: Date }
  | {
      ok: false;
      kind: StatusFetchErrorKind;
      statusCode?: number;
      message: string;
      checkedAt: Date;
    };

const VALID_DEP_STATES = new Set<DependencyState>(['healthy', 'unhealthy']);
const VALID_ERROR_CODES = new Set<ErrorCode>(['not_configured', 'timeout', 'unavailable']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDependencyCheck(value: unknown): value is DependencyCheck {
  if (!isRecord(value)) return false;
  if (typeof value.status !== 'string' || !VALID_DEP_STATES.has(value.status as DependencyState)) {
    return false;
  }
  if (
    value.latency_ms !== undefined &&
    value.latency_ms !== null &&
    (typeof value.latency_ms !== 'number' || !Number.isFinite(value.latency_ms))
  ) {
    return false;
  }
  if (
    value.error !== undefined &&
    value.error !== null &&
    (typeof value.error !== 'string' || !VALID_ERROR_CODES.has(value.error as ErrorCode))
  ) {
    return false;
  }
  return true;
}

export function isSystemStatusResponse(value: unknown): value is SystemStatusResponse {
  if (!isRecord(value)) return false;
  if (typeof value.application !== 'string' || typeof value.version !== 'string') return false;
  if (typeof value.timestamp !== 'string' || Number.isNaN(Date.parse(value.timestamp))) return false;
  if (typeof value.ready !== 'boolean') return false;
  if (value.status !== 'ready' && value.status !== 'not_ready') return false;
  if (typeof value.uptime_seconds !== 'number' || !Number.isFinite(value.uptime_seconds)) {
    return false;
  }
  if (!isRecord(value.dependencies)) return false;
  return (
    isDependencyCheck(value.dependencies.postgres) &&
    isDependencyCheck(value.dependencies.redis)
  );
}

export const SYSTEM_STATUS_ENDPOINT = '/api/v1/system/status';

export async function fetchSystemStatus(options?: {
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<StatusFetchResult> {
  const checkedAt = new Date();
  const timeoutMs = options?.timeoutMs ?? 4500;
  const controller = new AbortController();
  let timedOut = false;

  const timerId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  if (options?.signal) {
    if (options.signal.aborted) {
      window.clearTimeout(timerId);
      return {
        ok: false,
        kind: 'unreachable',
        message: 'Status request was cancelled before completing.',
        checkedAt,
      };
    }
    options.signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(SYSTEM_STATUS_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        ok: false,
        kind: response.status >= 500 ? 'unreachable' : 'http_error',
        statusCode: response.status,
        message:
          response.status >= 502 && response.status <= 504
            ? 'Local API proxy could not reach the backend service.'
            : `Backend returned HTTP ${response.status}.`,
        checkedAt: new Date(),
      };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        kind: 'invalid_response',
        message: 'Response from /api/v1/system/status was not valid JSON.',
        checkedAt: new Date(),
      };
    }

    if (!isSystemStatusResponse(payload)) {
      return {
        ok: false,
        kind: 'invalid_response',
        message: 'Response did not match the expected SystemStatusResponse contract.',
        checkedAt: new Date(),
      };
    }

    return { ok: true, data: payload, checkedAt: new Date() };
  } catch {
    return {
      ok: false,
      kind: timedOut ? 'timeout' : 'unreachable',
      message: timedOut
        ? 'Timed out waiting for /api/v1/system/status.'
        : 'Cannot reach the CausalChain backend at the configured proxy target.',
      checkedAt: new Date(),
    };
  } finally {
    window.clearTimeout(timerId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}
