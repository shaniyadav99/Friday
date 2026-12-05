// Keeps SQLite in sync with messages captured by the native service:
// on mount, when the app comes to the foreground, and on live "new message" events.

import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import { getOpenConversations, syncCapturedMessages, type Conversation } from './messages';

export function useIncomingMessages() {
  const db = useSQLiteContext();
  const [conversations, setConversations] = useState<Conversation[]>([]);

  const refresh = useCallback(async () => {
    await syncCapturedMessages(db);
    setConversations(await getOpenConversations(db));
  }, [db]);

  useEffect(() => {
    refresh();
    const appState = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    const sub = FridayNotifications?.addListener('onMessages', () => refresh());
    return () => {
      appState.remove();
      sub?.remove();
    };
  }, [refresh]);

  return { conversations, refresh };
}
