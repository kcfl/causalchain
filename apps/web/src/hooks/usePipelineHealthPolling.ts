import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPipelineHealth,
  type PipelineHealthFetchResult,
  type PipelineHealthResponse,
} from '../services/api/pipelineHealth';

export const PIPELINE_POLL_INTERVAL_MS = 5000;
const MAX_BACKOFF_MS = 30000;
const STALE_THRESHOLD_MS = 15000;

export type PipelineHealthKind = 'loading' | 'live' | 'stale' | 'unavailable';

export interface PipelineHealthPollingState {
  kind: PipelineHealthKind;
  isFetching: boolean;
  isPaused: boolean;
  data: PipelineHealthResponse | null;
  lastError: Extract<PipelineHealthFetchResult, { ok: false }> | null;
  lastSuccessAt: Date | null;
  lastCheckedAt: Date | null;
  refreshNow: () => void;
}

export function usePipelineHealthPolling(): PipelineHealthPollingState {
  const [snapshot, setSnapshot] = useState<{
    data: PipelineHealthResponse | null;
    lastError: Extract<PipelineHealthFetchResult, { ok: false }> | null;
    lastSuccessAt: Date | null;
    lastCheckedAt: Date | null;
    isFetching: boolean;
    isPaused: boolean;
    nowMs: number;
  }>(() => ({
    data: null,
    lastError: null,
    lastSuccessAt: null,
    lastCheckedAt: null,
    isFetching: true,
    isPaused: typeof document !== 'undefined' && document.hidden,
    nowMs: Date.now(),
  }));

  const unmountedRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const timerRef = useRef<number | null>(null);
  const failuresRef = useRef(0);
  const seqRef = useRef(0);

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const executePollRef = useRef<(manual: boolean) => void>(() => {});

  const scheduleNext = useCallback(
    (delayMs: number) => {
      clearScheduled();
      if (unmountedRef.current || document.hidden) {
        setSnapshot((prev) => ({ ...prev, isPaused: true }));
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        executePollRef.current(false);
      }, delayMs);
    },
    [clearScheduled],
  );

  const executePoll = useCallback(
    async (manual: boolean) => {
      if (unmountedRef.current) return;
      if (controllerRef.current) {
        if (!manual) return;
        controllerRef.current.abort();
      }
      clearScheduled();
      const controller = new AbortController();
      controllerRef.current = controller;
      const seq = ++seqRef.current;

      setSnapshot((prev) => ({ ...prev, isFetching: true, isPaused: false }));
      const result = await fetchPipelineHealth({ signal: controller.signal });
      if (unmountedRef.current || controller.signal.aborted || seq !== seqRef.current) return;
      controllerRef.current = null;

      const nowMs = Date.now();
      if (result.ok) {
        failuresRef.current = 0;
        setSnapshot({
          data: result.data,
          lastError: null,
          lastSuccessAt: result.checkedAt,
          lastCheckedAt: result.checkedAt,
          isFetching: false,
          isPaused: false,
          nowMs,
        });
        scheduleNext(PIPELINE_POLL_INTERVAL_MS);
        return;
      }

      failuresRef.current += 1;
      setSnapshot((prev) => ({
        ...prev,
        lastError: result,
        lastCheckedAt: result.checkedAt,
        isFetching: false,
        isPaused: false,
        nowMs,
      }));
      // Stop hammering backends that do not expose /api/v1/pipeline/health (404) until manual refresh.
      if (result.kind === 'not_available') return;
      const delay = Math.min(
        PIPELINE_POLL_INTERVAL_MS * 2 ** (failuresRef.current - 1),
        MAX_BACKOFF_MS,
      );
      scheduleNext(delay);
    },
    [clearScheduled, scheduleNext],
  );

  useEffect(() => {
    executePollRef.current = (manual) => {
      void executePoll(manual);
    };
  }, [executePoll]);

  useEffect(() => {
    unmountedRef.current = false;
    const init = window.setTimeout(() => {
      if (!document.hidden) {
        void executePoll(false);
      } else {
        setSnapshot((prev) => ({ ...prev, isFetching: false, isPaused: true }));
      }
    }, 0);

    const onVisibility = () => {
      if (document.hidden) {
        clearScheduled();
        controllerRef.current?.abort();
        controllerRef.current = null;
        setSnapshot((prev) => ({ ...prev, isFetching: false, isPaused: true, nowMs: Date.now() }));
      } else {
        void executePoll(false);
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unmountedRef.current = true;
      window.clearTimeout(init);
      clearScheduled();
      controllerRef.current?.abort();
      controllerRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearScheduled, executePoll]);

  const refreshNow = useCallback(() => {
    void executePoll(true);
  }, [executePoll]);

  const kind: PipelineHealthKind = !snapshot.data
    ? snapshot.lastError
      ? 'unavailable'
      : 'loading'
    : snapshot.lastError ||
        (snapshot.lastSuccessAt &&
          snapshot.nowMs - snapshot.lastSuccessAt.getTime() >= STALE_THRESHOLD_MS)
      ? 'stale'
      : 'live';

  return {
    kind,
    isFetching: snapshot.isFetching,
    isPaused: snapshot.isPaused,
    data: snapshot.data,
    lastError: snapshot.lastError,
    lastSuccessAt: snapshot.lastSuccessAt,
    lastCheckedAt: snapshot.lastCheckedAt,
    refreshNow,
  };
}
