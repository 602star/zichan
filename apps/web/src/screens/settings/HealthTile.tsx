import { CardMetric } from '../../ui/Card.js';
import styles from './HealthTile.module.css';

/** Backup status shares the metric vocabulary, with body-sized dates. */
export function HealthTile({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <CardMetric
      className={`is-detail ${styles.detailMetric}`}
      label={label}
      value={value}
      tone={tone === 'var(--positive)' ? 'positive' : tone === 'var(--negative)' ? 'negative' : 'default'}
    />
  );
}
