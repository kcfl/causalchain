import { useRef, useState, type FormEvent } from 'react';
import { usePathname, useRouter, useSearchParams } from '@/compat/next-navigation';
import { cityName } from '@/lib/journey';
import { ALLOWED_TRANSITIONS, EVENT_SCHEMA_VERSION, type ShipmentEventType } from '@/lib/transitions';
import { formatEventLabel, validateTrackingId } from '@/services/api/tracking';
import type { RecentShipment } from '../tracking/LiveShipmentTools';
import { postToScanner } from './usePipeline';
import styles from './ShipmentRail.module.css';

interface ShipmentRailProps {
  shipments: RecentShipment[] | null;
  onChanged: () => Promise<void>;
  loading: boolean;
}

const FACILITIES = ['AMD', 'BLR', 'BOM', 'CCU', 'DEL', 'HYD', 'MAA', 'NAG'];

function scanFacility(type: ShipmentEventType, shipment: RecentShipment): string {
  if (type === 'PICKED_UP') return shipment.origin_facility;
  if (type === 'DELIVERY_EXCEPTION' || type === 'IN_TRANSIT' || type === 'DEPARTED_FACILITY') {
    return shipment.current_facility;
  }
  return shipment.destination_facility;
}

export function ShipmentRail({ shipments, onChanged, loading }: ShipmentRailProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selectedId = (params.get('tracking') ?? '').trim();

  const pending = useRef<{ operation: string; key: string; time: string } | null>(null);
  // Reuse the same key and timestamp if a scanner response was lost after commit.
  const requestFor = (operation: string) => {
    if (pending.current?.operation !== operation) {
      pending.current = { operation, key: crypto.randomUUID(), time: new Date().toISOString() };
    }
    return pending.current;
  };

  const [adding, setAdding] = useState(false);
  const [newId, setNewId] = useState('');
  const [origin, setOrigin] = useState('BOM');
  const [destination, setDestination] = useState('DEL');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const select = (id: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('tracking', id);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  const selected = shipments?.find((item) => item.tracking_id === selectedId) ?? null;
  const acceptedStatus = selected?.accepted_status;
  const nextScans = acceptedStatus ? ALLOWED_TRANSITIONS[acceptedStatus].filter((type) => type !== acceptedStatus) : [];

  const openForm = () => {
    setNewId(`CC-${Math.floor(10000 + Math.random() * 90000)}`);
    setMessage(null);
    setAdding(true);
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (origin === destination) {
      setMessage({ text: 'Choose a destination that differs from the origin.', error: true });
      return;
    }
    if (busy) return;
    const result = validateTrackingId(newId.trim().toUpperCase());
    if (!result.ok) {
      setMessage({ text: result.message, error: true });
      return;
    }
    const id = result.value;
    setBusy(true);
    const problem = await postToScanner('/api/v1/shipments', {
      tracking_id: id,
      origin_facility: origin,
      destination_facility: destination,
      metadata: { source: 'live-console' },
    }, id, requestFor([id, origin, destination].join(':')).key);
    await onChanged();
    setBusy(false);
    setMessage(problem ? { text: problem, error: true } : { text: `${id} added.`, error: false });
    if (problem) return;
    setAdding(false);
    select(id);
  };

  const scan = async (type: ShipmentEventType) => {
    if (!selected || busy) return;
    setBusy(true);
    const request = requestFor([selected.tracking_id, selected.accepted_sequence, type].join(':'));
    const problem = await postToScanner(
      `/api/v1/shipments/${encodeURIComponent(selected.tracking_id)}/events`,
      {
        event_type: type,
        facility_id: scanFacility(type, selected),
        occurred_at: request.time,
        schema_version: EVENT_SCHEMA_VERSION,
      },
      selected.tracking_id,
      request.key,
    );
    await onChanged();
    setBusy(false);
    setMessage(
      problem
        ? { text: problem, error: true }
        : { text: `Scan accepted: ${formatEventLabel(type).toLowerCase()}.`, error: false },
    );
  };

  const facilityOptions = FACILITIES.map((code) => (
    <option key={code} value={code}>
      {cityName(code)}
    </option>
  ));

  return (
    <aside aria-busy={busy} className={styles.rail} aria-labelledby="shipments-title">
      <div className={styles.head}>
        <h2 id="shipments-title">Shipments</h2>
        <button type="button" disabled={busy} onClick={adding ? () => setAdding(false) : openForm} aria-expanded={adding}>
          {adding ? 'Cancel' : 'Add shipment'}
        </button>
      </div>

      {adding && (
        <form className={styles.form} onSubmit={(event) => void create(event)}>
          <label>
            Tracking ID
            <input
              name="tracking_id"
              disabled={busy}
              value={newId}
              onChange={(event) => setNewId(event.target.value.toUpperCase())}
              maxLength={64}
              spellCheck={false}
              autoComplete="off"
              required
            />
          </label>
          <div className={styles.pair}>
            <label>
              From
              <select name="origin_facility" disabled={busy} value={origin} onChange={(event) => setOrigin(event.target.value)}>
                {facilityOptions}
              </select>
            </label>
            <label>
              To
              <select name="destination_facility" disabled={busy} value={destination} onChange={(event) => setDestination(event.target.value)}>
                {facilityOptions}
              </select>
            </label>
          </div>
          <button type="submit" disabled={busy}>
            {busy ? 'Adding…' : 'Add shipment'}
          </button>
        </form>
      )}

      {message && (
        <p className={styles.message} data-error={message.error} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {loading ? (
        <p className={styles.empty}>Loading shipments…</p>
      ) : shipments === null ? (
        <p className={styles.empty} role="status">Shipment list unavailable. You can still inspect a tracking ID.</p>
      ) : shipments.length === 0 ? (
        <p className={styles.empty}>Add the first shipment to begin tracking scans.</p>
      ) : (
        <ul className={styles.list}>
          {shipments.map((item) => {
            const behind = item.accepted_sequence - item.last_sequence;
            const active = item.tracking_id === selectedId;
            return (
              <li key={item.tracking_id} data-shipment-id={item.tracking_id} data-active={active || undefined}>
                <button
                  type="button"
                  className={styles.item}
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => {
                    setMessage(null);
                    select(item.tracking_id);
                  }}
                >
                  <span className={styles.id} translate="no">
                    {item.tracking_id}
                  </span>
                  <span className={styles.status}>
                    {item.projected ? formatEventLabel(item.current_status) : 'Not visible yet'}
                  </span>
                  {behind > 0 && (
                    <span className={styles.behind}>
                      {behind} {behind === 1 ? 'scan' : 'scans'} behind
                    </span>
                  )}
                </button>
                {active && (
                  <div className={styles.scans}>
                    <span>{nextScans.length > 0 ? 'Add the next scan' : 'Delivered. No more scans.'}</span>
                    {nextScans.map((type) => (
                      <button key={type} data-scan={type} type="button" disabled={busy} onClick={() => void scan(type)}>
                        {formatEventLabel(type)}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
