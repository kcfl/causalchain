'use client';

import Link from '@/compat/next-link';
import { useEffect, useRef, useState } from 'react';
import { ALLOWED_TRANSITIONS, EVENT_SCHEMA_VERSION, SHIPMENT_EVENT_TYPES, type ShipmentEventType } from '@/lib/transitions';
import { STOPS, cityName, reachedStop, statusSentence } from '@/lib/journey';
import { formatEventLabel, TRACKING_ID_RE, type TrackingResponse } from '@/services/api/tracking';
import styles from './LiveShipmentTools.module.css';

export interface RecentShipment {
  tracking_id: string;
  origin_facility: string;
  destination_facility: string;
  current_status: ShipmentEventType;
  current_facility: string;
  last_sequence: number;
  projected: boolean;
  accepted_sequence: number;
  accepted_status: ShipmentEventType;
}

const FACILITY_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

function isRecentShipment(item: unknown): item is RecentShipment {
  if (!item || typeof item !== 'object') return false;
  const row = item as RecentShipment;
  return (
    typeof row.tracking_id === 'string' && TRACKING_ID_RE.test(row.tracking_id) &&
    [row.origin_facility, row.destination_facility, row.current_facility].every(
      (code) => typeof code === 'string' && FACILITY_RE.test(code),
    ) &&
    SHIPMENT_EVENT_TYPES.includes(row.current_status) &&
    SHIPMENT_EVENT_TYPES.includes(row.accepted_status) &&
    Number.isSafeInteger(row.last_sequence) && row.last_sequence >= 0 &&
    Number.isSafeInteger(row.accepted_sequence) && row.accepted_sequence >= 1 &&
    row.accepted_sequence >= row.last_sequence &&
    row.projected === (row.last_sequence > 0)
  );
}

export async function fetchRecentShipments(limit = 8, signal?: AbortSignal): Promise<RecentShipment[] | null> {
  try {
    const timeout = AbortSignal.timeout(8000);
    const res = await fetch(`/api/v1/shipments?limit=${limit}`, {
      cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return null;
    const rows: unknown = (await res.json())?.shipments;
    return Array.isArray(rows) && rows.length <= limit && rows.every(isRecentShipment) ? rows : null;
  } catch {
    return null;
  }
}

export function LiveShipmentList({ limit = 6 }: { limit?: number }) {
  const [items, setItems] = useState<RecentShipment[] | null>();

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      const rows = await fetchRecentShipments(limit, controller.signal);
      busy = false;
      if (controller.signal.aborted) return;
      setItems(rows);
    };
    void refresh();
    const id = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 3000);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [limit]);

  if (items === undefined) return <p role="status">Checking recent shipments…</p>;
  if (items === null) {
    return <p role="status">Recent shipments are unavailable. You can still enter a tracking ID above.</p>;
  }
  if (items.length === 0) {
    return (
      <div className={styles.empty}>
        <h2 className={styles.pickerTitle}>Enter a tracking ID above</h2>
        <p className={styles.pickerSubtitle}>There is no list of recent shipments to choose from yet.</p>
      </div>
    );
  }

  return (
    <div>
      <h2 className={styles.pickerTitle}>Recent shipments</h2>
      <p className={styles.pickerSubtitle}>Pick one to follow its journey.</p>
      <div className={styles.pickerGrid}>
        {items.map((s) => {
          const problem = s.current_status === 'DELIVERY_EXCEPTION';
          const stop = problem || !s.projected ? -1 : reachedStop([s.current_status]);
          return (
            <Link
              key={s.tracking_id}
              href={`/track/${encodeURIComponent(s.tracking_id)}`}
              className={styles.pickerCard}
              data-tone={problem ? 'problem' : s.current_status === 'DELIVERED' ? 'done' : undefined}
            >
              <span className={styles.pickerStatus}>
                {s.projected
                  ? statusSentence(s.current_status, s.current_facility, s.destination_facility)
                  : 'Waiting for the first tracking update'}
              </span>
              <span className={styles.pickerRoute}>
                {cityName(s.origin_facility)} to {cityName(s.destination_facility)}
              </span>
              <span className={styles.pips} aria-hidden="true">
                {STOPS.map((label, i) => (
                  <i key={label} data-on={i <= stop} />
                ))}
              </span>
              <span className={styles.pickerId} translate="no">
                {s.tracking_id}
              </span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function suggestedFacility(
  currentStatus: ShipmentEventType,
  currentFacility: string,
  destination: string,
): string {
  if (
    currentStatus === 'DEPARTED_FACILITY' ||
    currentStatus === 'IN_TRANSIT'
  ) {
    return destination;
  }
  return currentFacility;
}

export function TrackingScanner({
  data,
  onRefresh,
}: {
  data: TrackingResponse;
  onRefresh: () => void;
}) {
  const currentStatus = data.current_status;
  const [facility, setFacility] = useState(() =>
    suggestedFacility(currentStatus, data.current_facility, data.destination_facility),
  );
  const [busyType, setBusyType] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const pending = useRef<{ key: string; type: ShipmentEventType; facility: string; body: string } | null>(null);

  const allowedNext = ALLOWED_TRANSITIONS[currentStatus] ?? [];

  const sendEvent = async (eventType: ShipmentEventType) => {
    const cleanFacility = facility.trim().toUpperCase();
    if (!FACILITY_RE.test(cleanFacility)) {
      setMessage({ text: 'Enter a facility code (e.g. MAA, DEL, NAG).', error: true });
      return;
    }
    setBusyType(eventType);
    setMessage(null);
    // A lost HTTP response may follow a committed scan. Retry the same payload and key.
    if (pending.current?.type !== eventType || pending.current.facility !== cleanFacility) {
      pending.current = {
        key: crypto.randomUUID(),
        type: eventType,
        facility: cleanFacility,
        body: JSON.stringify({
          event_type: eventType,
          facility_id: cleanFacility,
          occurred_at: new Date().toISOString(),
          schema_version: EVENT_SCHEMA_VERSION,
        }),
      };
    }
    try {
      const res = await fetch(
        `/scanner/api/v1/shipments/${encodeURIComponent(data.tracking_id)}/events`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(12000),
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': pending.current.key,
          },
          body: pending.current.body,
        },
      );
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        setMessage({ text: `Scanner returned HTTP ${res.status}. Check the latest scan and retry.`, error: true });
        return;
      }
      const seq = payload?.event?.sequence;
      if (
        payload?.tracking_id !== data.tracking_id || !Number.isSafeInteger(seq) ||
        seq <= data.last_sequence || payload.event.event_type !== eventType ||
        payload.event.facility_id !== cleanFacility
      ) {
        setMessage({ text: 'The response did not match this scan. Refresh tracking to verify it.', error: true });
        return;
      }
      setMessage({
        text: `Scan #${seq} accepted. It is on its way to this page.`,
      });
      onRefresh();
    } catch {
      setMessage({ text: 'The scanner could not be reached. Try again.', error: true });
    } finally {
      setBusyType(null);
    }
  };

  return (
    <div className={styles.simPanel} data-testid="tracking-simulator">
      <h3 className={styles.simTitle}>Record a new scan</h3>
      <p className={styles.simDesc}>
        Selecting a scan sends it to the live scanner. Tracking updates automatically once it is processed.
      </p>

      {allowedNext.length > 0 ? (
        <div className={styles.simControls}>
          <label className={styles.facilityLabel} htmlFor={`sim-facility-${data.tracking_id}`}>
            Facility
          </label>
          <input
            id={`sim-facility-${data.tracking_id}`}
            className={styles.simInput}
            value={facility}
            onChange={(e) => setFacility(e.target.value.toUpperCase())}
            maxLength={32}
            spellCheck={false}
          />
          {Array.from(new Set([data.current_facility, data.destination_facility])).map((code) => (
            <button
              key={code}
              type="button"
              className={styles.facilityChip}
              onClick={() => setFacility(code)}
            >
              {code}
            </button>
          ))}
          <span className={styles.simSpacer} />
          {allowedNext.map((type) => (
            <button
              key={type}
              type="button"
              className={`${styles.simButton} ${
                type === 'DELIVERY_EXCEPTION' ? styles.simButtonWarn : ''
              }`}
              onClick={() => void sendEvent(type)}
              disabled={busyType !== null || (message !== null && !message.error)}
            >
              {busyType === type ? 'Recording…' : formatEventLabel(type)}
            </button>
          ))}
        </div>
      ) : (
        <p className={styles.terminalNote}>
          This parcel is delivered, so no more scans can be added.
        </p>
      )}

      {message && (
        <p
          className={`${styles.simMsg} ${message.error ? styles.simMsgError : ''}`}
          role={message.error ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
