import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { validateTrackingId } from '../../services/api/tracking';
import styles from './RecentShipmentsRail.module.css';

const RECENT_STORAGE_KEY = 'causalchain.recentTrackingIds.v1';
const MAX_RECENT = 8;

function readRecentIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && validateTrackingId(item).ok)
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function writeRecentIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_RECENT)));
  } catch {
    // Ignore storage quota/privacy failures; rail still works for the current session.
  }
}

/**
 * Read-only quick switcher for tracking IDs inspected in this browser.
 * No backend list endpoint or mutating scanner controls are exposed here.
 */
export function RecentShipmentsRail() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeParam = (searchParams.get('tracking') ?? '').trim();
  const [prevParam, setPrevParam] = useState('');
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecentIds());

  if (activeParam !== prevParam) {
    setPrevParam(activeParam);
    const check = validateTrackingId(activeParam);
    if (check.ok && recentIds[0] !== check.value) {
      const next = [check.value, ...recentIds.filter((id) => id !== check.value)].slice(
        0,
        MAX_RECENT,
      );
      writeRecentIds(next);
      setRecentIds(next);
    }
  }

  const handleSelect = (trackingId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('tracking', trackingId);
    setSearchParams(next);
  };

  const handleClear = () => {
    setRecentIds([]);
    writeRecentIds([]);
  };

  return (
    <aside className={styles.rail} aria-labelledby="recent-shipments-title">
      <div className={styles.head}>
        <h2 id="recent-shipments-title" className={styles.title}>
          Recent Shipments
        </h2>
        {recentIds.length > 0 && (
          <button type="button" className={styles.clearBtn} onClick={handleClear}>
            Clear
          </button>
        )}
      </div>
      <p className={styles.caption}>Local browser history · Read-only</p>

      {recentIds.length === 0 ? (
        <p className={styles.empty}>
          No backend shipment-list endpoint is configured. Inspect a tracking ID to pin it here.
        </p>
      ) : (
        <ul className={styles.list}>
          {recentIds.map((id) => {
            const active = id === activeParam;
            return (
              <li key={id} data-active={active || undefined}>
                <button
                  type="button"
                  className={styles.item}
                  aria-pressed={active}
                  onClick={() => handleSelect(id)}
                >
                  <span className={styles.id} translate="no">
                    {id}
                  </span>
                  <span className={styles.hint}>{active ? 'Selected' : 'Inspect'}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
