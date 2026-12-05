// Shared app state: settings + whether an API key is saved.
// Must be rendered inside <SQLiteProvider>.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useSQLiteContext } from 'expo-sqlite';
import { getApiKey, loadSettings, type AppSettings } from './settings';

type AppState = {
  settings: AppSettings | null;
  hasApiKey: boolean;
  reload: () => Promise<void>;
};

const AppContext = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);

  const reload = useCallback(async () => {
    const [s, key] = await Promise.all([loadSettings(db), getApiKey()]);
    setSettings(s);
    setHasApiKey(Boolean(key));
  }, [db]);

  useEffect(() => {
    reload();
  }, [reload]);

  return <AppContext.Provider value={{ settings, hasApiKey, reload }}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}
