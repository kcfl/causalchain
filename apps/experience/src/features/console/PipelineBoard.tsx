import type {
  PipelineComponentProbe,
  PipelineHealthResponse,
} from '../../../../web/src/services/api/pipelineHealth';
import type { PipelineStats } from './usePipeline';
import styles from './PipelineBoard.module.css';

interface PipelineBoardProps {
  health: PipelineHealthResponse | null;
  stats: PipelineStats | null;
  redisHealthy: boolean | null;
}

type Tone = 'ok' | 'wait' | 'stop' | 'unknown';

interface Station {
  name: string;
  job: string;
  value: number | null | undefined;
  unit: string;
  tone: Tone;
  state: string;
}

export function probeLabel(probe?: PipelineComponentProbe): string {
  if (!probe) return 'No data';
  if (probe.error === 'not_configured') return 'Not configured';
  if (probe.status === 'unavailable') return 'Unreachable';
  return probe.status === 'healthy' ? 'Healthy' : 'Unhealthy';
}

function probeTone(probe?: PipelineComponentProbe): Tone {
  if (!probe || probe.error === 'not_configured') return 'unknown';
  return probe.status === 'healthy' ? 'ok' : 'stop';
}

export function PipelineBoard({ health, stats, redisHealthy }: PipelineBoardProps) {
  const publisher = health?.publisher_probe;
  const worker = health?.worker_probe;
  const redis = health?.redis_consumer_group;
  const lag = redis?.status === 'available' ? redis.lag : null;
  const failed = stats?.outbox_failed ?? health?.outbox.failed_count;
  const pending = stats?.outbox_pending ?? health?.outbox.pending_count;
  const redisKnown = redisHealthy === true && redis?.status === 'available';
  const published = probeTone(publisher);
  const outboxTone = failed ? 'stop' : published === 'ok' && pending ? 'wait' : published;
  const behind = stats && stats.tracking_events < stats.shipment_events;
  const stations: Station[] = [
    {
      name: 'Scanner',
      job: 'Accepts each scan',
      value: stats?.shipment_events,
      unit: 'scans received',
      tone: stats ? 'ok' : 'unknown',
      state: stats ? 'Recorded' : 'No data',
    },
    {
      name: 'Outbox',
      job: 'Holds scans until sent',
      value: pending,
      unit: failed ? `waiting, ${failed} failed` : 'waiting to send',
      tone: outboxTone,
      state: `Publisher · ${probeLabel(publisher)}`,
    },
    {
      name: 'Redis queue',
      job: 'Carries scans to the worker',
      value: redisHealthy === false ? null : (lag ?? stats?.stream_length),
      unit: lag === null ? 'scans in stream' : 'waiting for delivery',
      tone: redisHealthy === false ? 'stop' : !redisKnown ? 'unknown' : lag ? 'wait' : 'ok',
      state: redisHealthy === false ? 'Unhealthy' : !redisKnown ? 'Group unknown' : lag ? 'Scans waiting' : 'Connected',
    },
    {
      name: 'Tracking worker',
      job: 'Updates each shipment',
      value: stats?.tracking_events,
      unit: 'scans processed',
      tone: probeTone(worker),
      state: probeLabel(worker),
    },
    {
      name: 'Tracking page',
      job: 'What customers see',
      value: stats?.tracking_projections,
      unit: 'shipments visible',
      tone: !stats ? 'unknown' : behind ? 'wait' : 'ok',
      state: !stats ? 'No data' : behind ? 'Behind' : 'Up to date',
    },
  ];

  const flowing = [
    !!stats, published === 'ok' && redisKnown && !failed,
    redisKnown && worker?.status === 'healthy', worker?.status === 'healthy' && !!stats,
  ];
  const pulses = [stats?.shipment_events, stats?.stream_length, stats?.tracking_events, stats?.tracking_events];

  return (
    <section data-pipeline-board={health && stats ? 'live' : 'unavailable'} className={styles.board} aria-labelledby="pipeline-title">
      <h2 id="pipeline-title" className={styles.title}>
        How a scan reaches the customer
      </h2>
      <ol className={styles.line}>
        {stations.map((station, i) => (
          <li key={station.name} data-station={station.name} className={styles.station} data-tone={station.tone}>
            <strong className={styles.name}>{station.name}</strong>
            <span className={styles.job}>{station.job}</span>
            <span className={styles.value}>{station.value ?? '–'}</span>
            <span className={styles.unit}>{station.unit}</span>
            <span className={styles.state}>{station.state}</span>
            {i < stations.length - 1 && (
              <span className={styles.link} data-flowing={flowing[i]} aria-hidden="true">
                {flowing[i] && <i key={pulses[i]} style={{ animationDelay: `${i === 3 ? 0.5 : 0}s` }} />}
              </span>
            )}
          </li>
        ))}
      </ol>

      {health && (
        <div className={styles.controls}>
          <p className={styles.hint}>
            <strong>Live probes</strong> &nbsp; Publisher · {probeLabel(publisher)} &nbsp; / &nbsp;
            Worker · {probeLabel(worker)}
          </p>
          <p className={styles.hint}>
            Redis lag covers the entire consumer group. Inspect a shipment to check its own scans.
          </p>
        </div>
      )}
    </section>
  );
}
