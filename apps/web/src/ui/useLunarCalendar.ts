import { useEffect, useSyncExternalStore } from 'react';
import { isLunarCalendarLoaded, loadLunarCalendar, subscribeLunarCalendar } from '@zichan/core';

/** Triggers lazy loading of lunar-typescript when `enabled` is true and re-renders once ready. */
export function useLunarCalendar(enabled = true): boolean {
  const loaded = useSyncExternalStore(subscribeLunarCalendar, isLunarCalendarLoaded, isLunarCalendarLoaded);
  useEffect(() => {
    if (!enabled || loaded) return;
    void loadLunarCalendar().catch(() => {
      /* Calendar remains usable with Gregorian dates and statutory holidays if the lunar chunk fails. */
    });
  }, [enabled, loaded]);
  return loaded;
}
