import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchTracking,
  validateTrackingId,
  type TrackingFetchResult,
  type TrackingProcessingResponse,
  type TrackingResponse,
} from '../services/api/tracking';

export const TRACKING_POLL_INTERVAL_MS = 5000;
export const TRACKING_MAX_BACKOFF_MS = 30000;

export type TrackingViewKind =
  | 'idle'
  | 'loading'
  | 'processing'
  | 'ready'
  | 'not_found'
  | 'invalid_input'
  | 'unavailable';

export interface TrackingErrorInfo {
  ok: false;
  kind: Extract<TrackingFetchResult, { ok: false }>['kind'];
  statusCode?: number;
  errorCode?: string;
  message: string;
  checkedAt?: Date;
}

export interface TrackingPollingState {
  trackingId: string | null;
  kind: TrackingViewKind;
  isFetching: boolean;
  isPaused: boolean;
  data: TrackingResponse | null;
  processing: TrackingProcessingResponse | null;
  lastError: TrackingErrorInfo | null;
  lastSuccessAt: Date | null;
  lastCheckedAt: Date | null;
  nextRetryDelayMs: number | null;
  connectionLost: boolean;
  refreshNow: () => void;
}

interface Snapshot {
  forId: string | null;
  data: TrackingResponse | null;
  processing: TrackingProcessingResponse | null;
  lastError: Extract<TrackingFetchResult, { ok: false }> | null;
  lastSuccessAt: Date | null;
  lastCheckedAt: Date | null;
  isFetching: boolean;
  isPaused: boolean;
  nextRetryDelayMs: number | null;
}

function emptySnapshot(forId: string | null): Snapshot {
  return {
    forId,
    data: null,
    processing: null,
    lastError: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
    isFetching: false,
    isPaused: typeof document !== 'undefined' && document.hidden,
    nextRetryDelayMs: null,
  };
}

function isRetryableError(kind: Extract<TrackingFetchResult, { ok: false }>['kind']): boolean {
  return (
    kind === 'unavailable' ||
    kind === 'timeout' ||
    kind === 'unreachable' ||
    kind === 'invalid_response'
  );
}

export function useTrackingPolling(
  rawTrackingId: string | null,
  options?: { pollIntervalMs?: number; timeoutMs?: number },
): TrackingPollingState {
  const pollIntervalMs = options?.pollIntervalMs ?? TRACKING_POLL_INTERVAL_MS;
  const timeoutMs = options?.timeoutMs;

  const trimmed = rawTrackingId ? rawTrackingId.trim() : '';
  const validation = trimmed ? validateTrackingId(trimmed) : null;
  const validId = validation && validation.ok ? validation.value : null;

  const [snapshot, setSnapshot] = useState<Snapshot>(() => emptySnapshot(validId));

  const activeIdRef = useRef<string | null>(validId);
  const inFlightControllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const requestSeqRef = useRef(0);
  const stopAutoPollRef = useRef(false);
  const unmountedRef = useRef(false);

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const executePollRef = useRef<(reason: 'initial' | 'interval' | 'manual' | 'visible') => void>(
    () => {},
  );

  const scheduleNext = useCallback(
    (targetId: string, delayMs: number) => {
      clearScheduled();
      if (unmountedRef.current || activeIdRef.current !== targetId) return;
      if (document.hidden) {
        setSnapshot((prev) =>
          prev.forId === targetId
            ? { ...prev, isPaused: true, nextRetryDelayMs: null }
            : prev,
        );
        return;
      }
      setSnapshot((prev) =>
        prev.forId === targetId
          ? { ...prev, isPaused: false, nextRetryDelayMs: delayMs }
          : prev,
      );
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        executePollRef.current('interval');
      }, delayMs);
    },
    [clearScheduled],
  );

  const executePoll = useCallback(
    async (reason: 'initial' | 'interval' | 'manual' | 'visible') => {
      const targetId = activeIdRef.current;
      if (unmountedRef.current || !targetId) return;

      if (inFlightControllerRef.current) {
        if (reason !== 'manual') return;
        inFlightControllerRef.current.abort();
      }

      clearScheduled();
      const controller = new AbortController();
      inFlightControllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      setSnapshot((prev) => {
        const base = prev.forId === targetId ? prev : emptySnapshot(targetId);
        return { ...base, isFetching: true, isPaused: false };
      });

      const result = await fetchTracking(targetId, {
        signal: controller.signal,
        timeoutMs,
      });

      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        seq !== requestSeqRef.current ||
        activeIdRef.current !== targetId ||
        (!result.ok && result.kind === 'aborted')
      ) {
        return;
      }
      inFlightControllerRef.current = null;

      if (result.ok) {
        failuresRef.current = 0;
        stopAutoPollRef.current = false;
        setSnapshot((prev) => {
          const base = prev.forId === targetId ? prev : emptySnapshot(targetId);
          return result.kind === 'ready'
            ? {
                ...base,
                forId: targetId,
                data: result.data,
                processing: null,
                lastError: null,
                lastSuccessAt: result.checkedAt,
                lastCheckedAt: result.checkedAt,
                isFetching: false,
                nextRetryDelayMs: pollIntervalMs,
              }
            : {
                ...base,
                forId: targetId,
                data: null,
                processing: result.data,
                lastError: null,
                lastSuccessAt: result.checkedAt,
                lastCheckedAt: result.checkedAt,
                isFetching: false,
                nextRetryDelayMs: pollIntervalMs,
              };
        });
        scheduleNext(targetId, pollIntervalMs);
        return;
      }

      if (!isRetryableError(result.kind)) {
        // 404/422 are terminal until user retries manually or enters a different ID.
        failuresRef.current = 0;
        stopAutoPollRef.current = true;
        setSnapshot((prev) => {
          const base = prev.forId === targetId ? prev : emptySnapshot(targetId);
          return {
            ...base,
            forId: targetId,
            data: null,
            processing: null,
            lastError: result,
            lastCheckedAt: result.checkedAt,
            isFetching: false,
            nextRetryDelayMs: null,
          };
        });
        return;
      }

      failuresRef.current += 1;
      stopAutoPollRef.current = false;
      const nextDelay = Math.min(
        pollIntervalMs * 2 ** (failuresRef.current - 1),
        TRACKING_MAX_BACKOFF_MS,
      );
      setSnapshot((prev) => {
        const base = prev.forId === targetId ? prev : emptySnapshot(targetId);
        return {
          ...base,
          forId: targetId,
          lastError: result,
          lastCheckedAt: result.checkedAt,
          isFetching: false,
          nextRetryDelayMs: nextDelay,
        };
      });
      scheduleNext(targetId, nextDelay);
    },
    [clearScheduled, pollIntervalMs, scheduleNext, timeoutMs],
  );

  useEffect(() => {
    executePollRef.current = (reason) => {
      void executePoll(reason);
    };
  }, [executePoll]);

  useEffect(() => {
    unmountedRef.current = false;
    activeIdRef.current = validId;
    failuresRef.current = 0;
    stopAutoPollRef.current = false;
    requestSeqRef.current += 1;

    // Cancel any previous tracking ID's in-flight request and timer immediately.
    inFlightControllerRef.current?.abort();
    inFlightControllerRef.current = null;
    clearScheduled();

    if (!validId) {
      return () => {
        unmountedRef.current = true;
      };
    }

    const initialTimer = window.setTimeout(() => {
      if (!document.hidden) {
        void executePoll('initial');
      } else {
        setSnapshot({ ...emptySnapshot(validId), isPaused: true });
      }
    }, 0);

    const handleVisibility = () => {
      if (document.hidden) {
        clearScheduled();
        inFlightControllerRef.current?.abort();
        inFlightControllerRef.current = null;
        setSnapshot((prev) =>
          prev.forId === validId
            ? { ...prev, isFetching: false, isPaused: true, nextRetryDelayMs: null }
            : prev,
        );
      } else if (!stopAutoPollRef.current) {
        void executePoll('visible');
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      unmountedRef.current = true;
      window.clearTimeout(initialTimer);
      clearScheduled();
      inFlightControllerRef.current?.abort();
      inFlightControllerRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [clearScheduled, executePoll, validId]);

  const refreshNow = useCallback(() => {
    if (!activeIdRef.current) return;
    stopAutoPollRef.current = false;
    void executePoll('manual');
  }, [executePoll]);

  // Guard against rendering a previous tracking ID's snapshot before state resets on switch.
  const current = snapshot.forId === validId ? snapshot : emptySnapshot(validId);

  if (!trimmed) {
    return {
      trackingId: null,
      kind: 'idle',
      isFetching: false,
      isPaused: false,
      data: null,
      processing: null,
      lastError: null,
      lastSuccessAt: null,
      lastCheckedAt: null,
      nextRetryDelayMs: null,
      connectionLost: false,
      refreshNow,
    };
  }

  if (validation && !validation.ok) {
    return {
      trackingId: trimmed,
      kind: 'invalid_input',
      isFetching: false,
      isPaused: false,
      data: null,
      processing: null,
      lastError: {
        ok: false,
        kind: 'invalid_input',
        statusCode: 422,
        errorCode: 'INVALID_INPUT',
        message: validation.message,
      },
      lastSuccessAt: null,
      lastCheckedAt: null,
      nextRetryDelayMs: null,
      connectionLost: false,
      refreshNow,
    };
  }

  const connectionLost =
    current.lastError !== null &&
    isRetryableError(current.lastError.kind) &&
    (current.data !== null || current.processing !== null);

  let kind: TrackingViewKind;
  if (current.data) {
    kind = 'ready';
  } else if (current.processing) {
    kind = 'processing';
  } else if (current.lastError?.kind === 'not_found') {
    kind = 'not_found';
  } else if (current.lastError?.kind === 'invalid_input') {
    kind = 'invalid_input';
  } else if (current.lastError) {
    kind = 'unavailable';
  } else {
    kind = 'loading';
  }

  return {
    trackingId: validId,
    kind,
    isFetching: current.isFetching,
    isPaused: current.isPaused,
    data: current.data,
    processing: current.processing,
    lastError: current.lastError,
    lastSuccessAt: current.lastSuccessAt,
    lastCheckedAt: current.lastCheckedAt,
    nextRetryDelayMs: current.nextRetryDelayMs,
    connectionLost,
    refreshNow,
  };
}
