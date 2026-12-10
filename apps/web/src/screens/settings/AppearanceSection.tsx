import {
  DARK_THEMES,
  THEME_DESCRIPTIONS,
  THEME_MODE_NAMES,
  THEME_NAMES,
  THEMES,
  type ThemeId,
  type ThemeModePreference,
} from '../../theme.js';
import styles from './AppearanceSection.module.css';

export interface AppearanceSectionProps {
  theme: ThemeId;
  mode: ThemeModePreference;
  resolvedMode: 'light' | 'dark';
  setTheme: (theme: ThemeId) => void;
  setMode: (mode: ThemeModePreference) => void;
}

export function AppearanceSection({
  theme,
  mode,
  resolvedMode,
  setTheme,
  setMode,
}: AppearanceSectionProps) {
  return (
    <section className="zc-section" aria-label="视觉方案">
      <h2 className="zc-section-title">视觉方案</h2>
      <p className="zc-caption">切换账册书衣、纸色与墨温，朱色操作与收入藍／支出赤语义保持一致。只影响本机显示，不改变账本数据、同步内容或其它设备上的外观。</p>
      <div role="radiogroup" aria-label="视觉方案" className={styles.grid}>
        {(Object.keys(THEMES) as ThemeId[]).map((id) => {
          const palette = resolvedMode === 'dark' ? DARK_THEMES[id] : THEMES[id];
          return (
            <button
              key={id}
              type="button"
              role="radio"
              className={`${styles.option} ${styles.specimen}`}
              aria-label={THEME_NAMES[id]}
              aria-describedby={`theme-description-${id}`}
              aria-checked={theme === id}
              onClick={() => setTheme(id)}
            >
              <span
                aria-hidden="true"
                className={styles.folio}
                style={{
                  background: palette['--bg'],
                  borderColor: palette['--border-strong'],
                }}
              >
                <span className={styles.spine} style={{ background: palette['--sidebar-bg'] }}>
                  <span className={styles.mark} style={{ background: palette['--sidebar-brand'] }} />
                </span>
                <span className={styles.page} style={{ background: palette['--surface'], borderColor: palette['--border'] }}>
                  <span className={styles.rule} style={{ borderColor: palette['--fg'] }} />
                  <span className={styles.lines}>
                    <span style={{ background: palette['--positive'] }} />
                    <span style={{ background: palette['--negative'] }} />
                  </span>
                  <span className={styles.seal} style={{ borderColor: palette['--accent'], background: palette['--accent-soft'] }} />
                </span>
              </span>
              <span className={styles.copy}>
                <strong>{THEME_NAMES[id]}</strong>
                <span id={`theme-description-${id}`}>{THEME_DESCRIPTIONS[id]}</span>
              </span>
            </button>
          );
        })}
      </div>
      <h2 className={`zc-section-title ${styles.modeTitle}`}>明暗</h2>
      <p className="zc-caption">
        默认跟随系统。选择「跟随系统」时，系统切换深浅色会立即生效，无需重新打开页面。
        {mode === 'system' ? `当前系统为${resolvedMode === 'dark' ? '深色' : '浅色'}。` : ''}
      </p>
      <div role="radiogroup" aria-label="明暗" className={styles.modeGroup}>
        {(['system', 'light', 'dark'] as ThemeModePreference[]).map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            className={`${styles.option} ${styles.modeOption}`}
            aria-checked={mode === option}
            onClick={() => setMode(option)}
          >
            <span aria-hidden="true" className={`${styles.modeDot}${option === 'dark' ? ` ${styles.modeDotDark}` : option === 'light' ? ` ${styles.modeDotLight}` : ''}`} />
            {THEME_MODE_NAMES[option]}
          </button>
        ))}
      </div>
    </section>
  );
}
