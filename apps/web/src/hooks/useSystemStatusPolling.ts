import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchSystemStatus,
  type StatusFetchResult,
  type SystemStatusResponse,
} from '../services/api/systemStatus';

export const POLL_INTERVAL_MS = 5000;
export const MAX_BACKOFF_MS = 30000;
export const STALE_THRESHOLD_MS = 15000;

export type ConsoleStatusKind =
  | 'connecting'
  | 'healthy'
  | 'degraded'
  | 'stale'
  | 'disconnected';

export interface SystemStatusPollingState {
  kind: ConsoleStatusKind;
  isFetching: boolean;
  isPaused: boolean;
  data: SystemStatusResponse | null;
  lastError: Extract<StatusFetchResult, { ok: false }> | null;
  lastSuccessAt: Date | null;
  lastCheckedAt: Date | null;
  nextRetryDelayMs: number | null;
  nextPollAt: number | null;
  consecutiveFailures: number;
  refreshNow: () => void;
}

export function computeBackoffDelay(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return POLL_INTERVAL_MS;
  const delay = POLL_INTERVAL_MS * 2 ** (consecutiveFailures - 1);
  return Math.min(delay, MAX_BACKOFF_MS);
}

export function deriveStatusKind(params: {
  data: SystemStatusResponse | null;
  lastSuccessAt: Date | null;
  lastError: Extract<StatusFetchResult, { ok: false }> | null;
  nowMs: number;
}): ConsoleStatusKind {
  const { data, lastSuccessAt, lastError, nowMs } = params;
  if (!data && !lastError) {
    return 'connecting';
  }
  if (!data && lastError) {
    return 'disconnected';
  }
  const ageMs = lastSuccessAt ? nowMs - lastSuccessAt.getTime() : Infinity;
  if (lastError || ageMs >= STALE_THRESHOLD_MS) {
    return 'stale';
  }
  return data?.ready ? 'healthy' : 'degraded';
}

export function useSystemStatusPolling(options?: {
  pollIntervalMs?: number;
  staleThresholdMs?: number;
}): SystemStatusPollingState {
  const pollIntervalMs = options?.pollIntervalMs ?? POLL_INTERVAL_MS;
  const staleThresholdMs = options?.staleThresholdMs ?? STALE_THRESHOLD_MS;

  const [snapshot, setSnapshot] = useState<{
    data: SystemStatusResponse | null;
    lastError: Extract<StatusFetchResult, { ok: false }> | null;
    lastSuccessAt: Date | null;
    lastCheckedAt: Date | null;
    isFetching: boolean;
    isPaused: boolean;
    consecutiveFailures: number;
    nextRetryDelayMs: number | null;
    nextPollAt: number | null;
    nowMs: number;
  }>(() => ({
    data: null,
    lastError: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
    isFetching: true,
    isPaused: typeof document !== 'undefined' && document.hidden,
    consecutiveFailures: 0,
    nextRetryDelayMs: null,
    nextPollAt: null,
    nowMs: Date.now(),
  }));

  const unmountedRef = useRef(false);
  const inFlightControllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const requestSeqRef = useRef(0);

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
    (delayMs: number) => {
      clearScheduled();
      if (unmountedRef.current || document.hidden) {
        setSnapshot((prev) => ({
          ...prev,
          isPaused: true,
          nextPollAt: null,
          nextRetryDelayMs: null,
        }));
        return;
      }
      const nextPollAt = Date.now() + delayMs;
      setSnapshot((prev) => ({
        ...prev,
        isPaused: false,
        nextPollAt,
        nextRetryDelayMs: delayMs,
      }));
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        executePollRef.current('interval');
      }, delayMs);
    },
    [clearScheduled],
  );

  const executePoll = useCallback(
    async (reason: 'initial' | 'interval' | 'manual' | 'visible') => {
      if (unmountedRef.current) return;

      // Avoid overlapping polls during automatic ticks; manual refresh aborts stale in-flight request.
      if (inFlightControllerRef.current) {
        if (reason !== 'manual') return;
        inFlightControllerRef.current.abort();
      }

      clearScheduled();
      const controller = new AbortController();
      inFlightControllerRef.current = controller;
      const seq = ++requestSeqRef.current;

      setSnapshot((prev) => ({
        ...prev,
        isFetching: true,
        isPaused: false,
        nextPollAt: null,
      }));

      const result = await fetchSystemStatus({ signal: controller.signal });

      // Ignore aborted or superseded responses.
      if (unmountedRef.current || controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }
      inFlightControllerRef.current = null;

      const nowMs = Date.now();
      if (result.ok) {
        failuresRef.current = 0;
        setSnapshot((prev) => ({
          ...prev,
          data: result.data,
          lastError: null,
          lastSuccessAt: result.checkedAt,
          lastCheckedAt: result.checkedAt,
          isFetching: false,
          consecutiveFailures: 0,
          nowMs,
        }));
        scheduleNext(pollIntervalMs);
      } else {
        failuresRef.current += 1;
        const nextDelay = Math.min(
          pollIntervalMs * 2 ** (failuresRef.current - 1),
          MAX_BACKOFF_MS,
        );
        setSnapshot((prev) => ({
          ...prev,
          lastError: result,
          lastCheckedAt: result.checkedAt,
          isFetching: false,
          consecutiveFailures: failuresRef.current,
          nowMs,
        }));
        scheduleNext(nextDelay);
      }
    },
    [clearScheduled, pollIntervalMs, scheduleNext],
  );

  useEffect(() => {
    executePollRef.current = (reason) => {
      void executePoll(reason);
    };
  }, [executePoll]);

  useEffect(() => {
    unmountedRef.current = false;

    const initialTimer = window.setTimeout(() => {
      if (!document.hidden) {
        void executePoll('initial');
      } else {
        setSnapshot((prev) => ({ ...prev, isFetching: false, isPaused: true }));
      }
    }, 0);

    const handleVisibility = () => {
      if (document.hidden) {
        clearScheduled();
        inFlightControllerRef.current?.abort();
        inFlightControllerRef.current = null;
        setSnapshot((prev) => ({
          ...prev,
          isFetching: false,
          isPaused: true,
          nextPollAt: null,
          nowMs: Date.now(),
        }));
      } else {
        void executePoll('visible');
      }
    };

    // Lightweight 1s heartbeat tick solely to re-evaluate staleness threshold while visible.
    const freshnessTicker = window.setInterval(() => {
      if (document.hidden) return;
      setSnapshot((prev) => {
        if (!prev.lastSuccessAt) return prev;
        const elapsed = Date.now() - prev.lastSuccessAt.getTime();
        if (elapsed < staleThresholdMs) return prev;
        return { ...prev, nowMs: Date.now() };
      });
    }, 1000);

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      unmountedRef.current = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(freshnessTicker);
      clearScheduled();
      inFlightControllerRef.current?.abort();
      inFlightControllerRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [clearScheduled, executePoll, staleThresholdMs]);

  const refreshNow = useCallback(() => {
    void executePoll('manual');
  }, [executePoll]);

  const kind = deriveStatusKind({
    data: snapshot.data,
    lastSuccessAt: snapshot.lastSuccessAt,
    lastError: snapshot.lastError,
    nowMs: snapshot.nowMs,
  });

  // Override threshold dynamically when custom staleThresholdMs is supplied (e.g., unit tests).
  const adjustedKind: ConsoleStatusKind =
    kind === 'healthy' || kind === 'degraded'
      ? snapshot.lastSuccessAt && snapshot.nowMs - snapshot.lastSuccessAt.getTime() >= staleThresholdMs
        ? 'stale'
        : kind
      : kind;

  return {
    kind: adjustedKind,
    isFetching: snapshot.isFetching,
    isPaused: snapshot.isPaused,
    data: snapshot.data,
    lastError: snapshot.lastError,
    lastSuccessAt: snapshot.lastSuccessAt,
    lastCheckedAt: snapshot.lastCheckedAt,
    nextRetryDelayMs: snapshot.nextRetryDelayMs,
    nextPollAt: snapshot.nextPollAt,
    consecutiveFailures: snapshot.consecutiveFailures,
    refreshNow,
  };
}
