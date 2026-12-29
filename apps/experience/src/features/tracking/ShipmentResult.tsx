import { useEffect, useState } from 'react';
import { STOPS, cityName, reachedStop, statusSentence, timeAgo } from '@/lib/journey';
import { formatUtcTimestamp } from '../../lib/format';
import { formatEventLabel, type TrackingResponse } from '../../services/api/tracking';
import styles from './ShipmentResult.module.css';

interface ShipmentResultProps {
  data: TrackingResponse;
  stale: boolean;
  isFetching: boolean;
  onRefresh: () => void;
}

function MiniParcel() {
  return (
    <svg viewBox="0 0 46 44" width="46" height="44" aria-hidden="true">
      <rect x="5" y="6" width="36" height="31" rx="8" fill="#D96016" />
      <rect x="18" y="4" width="10" height="8" rx="2" fill="#E3CFA9" />
      <rect x="10" y="13" width="26" height="14" rx="6" fill="#F4EFE4" />
      <rect x="16" y="16" width="4" height="7" rx="2" fill="#10241C" />
      <rect x="26" y="16" width="4" height="7" rx="2" fill="#10241C" />
      <path d="M4 28 Q23 34 42 28 V33 Q23 39 4 33Z" fill="#1D6B52" />
      <path d="M8 31h6v9H7z" fill="#1D6B52" />
      <path d="M6 9 Q14 3 23 5 T40 9 Q36 11 32 9 T23 10 T13 10 T6 9Z" fill="#fff" />
    </svg>
  );
}

export function ShipmentResult({ data, stale, isFetching, onRefresh }: ShipmentResultProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const stop = reachedStop(data.events.map((ev) => ev.event_type));
  const progress = (stop / (STOPS.length - 1)) * 100;
  const problem = data.current_status === 'DELIVERY_EXCEPTION';
  const history = [...data.events].reverse();

  return (
    <>
      <article className={styles.journey} data-problem={problem || undefined} data-shipment-status={data.current_status}>
        <header className={styles.head}>
          <div>
            <p className={styles.id} translate="no">
              {data.tracking_id}
            </p>
            <h2 className={styles.status}>
              {statusSentence(data.current_status, data.current_facility, data.destination_facility)}
            </h2>
            <p className={styles.when}>
              {stale ? 'Last known update: ' : 'Last scan: '}
              {timeAgo(data.last_event_at, now)}
            </p>
          </div>
          <button type="button" className={styles.refresh} onClick={onRefresh} disabled={isFetching}>
            {isFetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </header>

        <div className={styles.route} style={{ '--progress': `${progress}%` } as React.CSSProperties}>
          <div className={styles.ends}>
            <span>
              <small>From</small>
              {cityName(data.origin_facility)}
            </span>
            <span>
              <small>To</small>
              {cityName(data.destination_facility)}
            </span>
          </div>
          <div className={styles.rail} aria-hidden="true">
            <span className={styles.fill} />
            <span className={styles.parcel}>
              <MiniParcel />
            </span>
          </div>
          <ol className={styles.stops}>
            {STOPS.map((label, i) => (
              <li
                key={label}
                data-state={i < stop ? 'done' : i === stop ? 'now' : 'next'}
                aria-current={i === stop ? 'step' : undefined}
              >
                {label}
              </li>
            ))}
          </ol>
        </div>
      </article>

      <section className={styles.history} aria-labelledby="history-title">
        <h3 id="history-title" className={styles.historyTitle}>
          Scan history
        </h3>
        <ol className={styles.list} data-testid="tracking-timeline" reversed>
          {history.map((ev, i) => (
            <li
              key={ev.event_id}
              data-sequence={ev.sequence}
              className={styles.item}
              data-latest={i === 0 || undefined}
              data-tone={
                ev.event_type === 'DELIVERY_EXCEPTION' ? 'problem' : ev.event_type === 'DELIVERED' ? 'done' : undefined
              }
            >
              <div className={styles.event}>
                <strong>{formatEventLabel(ev.event_type)}</strong>
                <span>
                  {cityName(ev.facility_id)}
                  {cityName(ev.facility_id) !== ev.facility_id && <code translate="no"> {ev.facility_id}</code>}
                </span>
              </div>
              <div className={styles.time}>
                <strong>{timeAgo(ev.occurred_at, now)}</strong>
                <time dateTime={ev.occurred_at}>{formatUtcTimestamp(ev.occurred_at)}</time>
              </div>
            </li>
          ))}
        </ol>
        <details className={styles.technical}>
          <summary>System timestamps</summary>
          <div className={styles.scroll}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Scan</th>
                  <th scope="col">Received</th>
                  <th scope="col">Shown on this page</th>
                </tr>
              </thead>
              <tbody>
                {history.map((ev) => (
                  <tr key={ev.event_id}>
                    <td>#{ev.sequence}</td>
                    <td>{ev.ingested_at ? formatUtcTimestamp(ev.ingested_at) : 'Not recorded'}</td>
                    <td>{formatUtcTimestamp(ev.projected_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>
    </>
  );
}
