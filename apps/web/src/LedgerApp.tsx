import { useEffect } from 'react';
import { StoreProvider } from './db/store.js';
import { App } from './App.js';
import { UndoProvider } from './ui/UndoToast.js';
import { CalendarReminderDelivery } from './calendar-reminders.js';
import { startAppFontWarmup } from './font-loader.js';

export function LedgerApp() {
  useEffect(() => {
    startAppFontWarmup();
  }, []);
  return <StoreProvider><UndoProvider><CalendarReminderDelivery /><App /></UndoProvider></StoreProvider>;
}
