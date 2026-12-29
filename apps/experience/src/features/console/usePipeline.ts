import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchPipelineHealth,
  type PipelineHealthResponse,
} from '../../../../web/src/services/api/pipelineHealth';
import { fetchRecentShipments, type RecentShipment } from '../tracking/LiveShipmentTools';

export interface PipelineStats {
  shipments: number;
  shipment_events: number;
  outbox_pending: number;
  outbox_failed: number;
  stream_length: number | null;
  tracking_projections: number;
  tracking_events: number;
}

async function fetchStats(signal: AbortSignal): Promise<PipelineStats | null> {
  try {
    const response = await fetch('/api/v1/pipeline/stats', { cache: 'no-store', signal });
    if (!response.ok) return null;
    const data = await response.json();
    const count = (value: unknown) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    if (!data || ![data.shipments, data.shipment_events, data.outbox_pending, data.outbox_failed,
      data.tracking_projections, data.tracking_events].every(count)) return null;
    return data.stream_length === null || count(data.stream_length) ? data : null;
  } catch {
    return null;
  }
}

interface Snapshot {
  stats: PipelineStats | null;
  health: PipelineHealthResponse | null;
  shipments: RecentShipment[] | null;
}

export function usePipeline() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const active = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(9000)]);
    const [stats, health, shipments] = await Promise.all([
      fetchStats(signal),
      fetchPipelineHealth({ signal }),
      fetchRecentShipments(20, signal),
    ]);
    if (!request.signal.aborted) {
      active.current = null;
      setSnapshot({ stats, health: health.ok ? health.data : null, shipments });
    }
  }, []);

  useEffect(() => {
    // A timed-out worker probe can take longer than the refresh interval.
    const poll = () => {
      if (!document.hidden && !active.current) void refresh();
    };
    void refresh();
    const id = window.setInterval(poll, 3000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      document.removeEventListener('visibilitychange', poll);
      window.clearInterval(id);
      active.current?.abort();
    };
  }, [refresh]);

  return {
    loading: !snapshot,
    stats: snapshot?.stats ?? null,
    health: snapshot?.health ?? null,
    shipments: snapshot?.shipments ?? null,
    refresh,
  };
}

export async function postToScanner(
  path: string,
  body: Record<string, unknown>,
  trackingId: string,
  key: string,
): Promise<string | null> {
  try {
    const response = await fetch('/scanner' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    if (response.status === 409) return 'Shipment already exists or scan conflicts with its current status. Refresh and try again.';
    if (response.status === 422) return 'Check the tracking ID, facilities and event type.';
    if (!response.ok) return `Scanner returned HTTP ${response.status}. Check the shipment before retrying.`;
    const data = await response.json();
    const matches = body.event_type
      ? data?.tracking_id === trackingId && data.event?.event_type === body.event_type &&
        data.event.facility_id === body.facility_id
      : data?.shipment?.tracking_id === trackingId && data.shipment.origin_facility === body.origin_facility &&
        data.shipment.destination_facility === body.destination_facility;
    if (!matches || typeof data?.replayed !== 'boolean') {
      return 'The scanner response could not be verified. Check the shipment before retrying.';
    }
    return null;
  } catch {
    return 'No confirmation from the scanner. Check the shipment before retrying.';
  }
}
