// Shared app state, fast 1-shot background wake handler, and Dynamic Island coordinator.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import { askFridayFromAudio } from '../ai/assistant';
import type { PendingReplyAction } from '../ai/tools';
import type { BrainDeviceAction } from './brain';
import { migrateLocalMemoriesToBrain } from './brain';
import { syncBrainNow } from './brainSync';
import { getAiCredentials, getBrainConfig, loadSettings, type AppSettings } from './settings';
import { speak } from './speech';
import { takeParkedCards } from './pendingCards';

export type AssistantPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

type AppStateCtx = {
  settings: AppSettings | null;
  hasApiKey: boolean;
  chatVersion: number;
  assistantPhase: AssistantPhase;
  setAssistantPhase: (phase: AssistantPhase) => void;
  islandPendingReplies: PendingReplyAction[];
  clearIslandPendingReplies: () => void;
  islandBrainActions: BrainDeviceAction[];
  clearIslandBrainActions: () => void;
  reload: () => Promise<void>;
};

const AppContext = createContext<AppStateCtx | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const db = useSQLiteContext();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [chatVersion, setChatVersion] = useState(0);
  const [assistantPhase, setAssistantPhase] = useState<AssistantPhase>('idle');
  const [islandPendingReplies, setIslandPendingReplies] = useState<PendingReplyAction[]>([]);
  const [islandBrainActions, setIslandBrainActions] = useState<BrainDeviceAction[]>([]);

  const settingsRef = useRef<AppSettings | null>(null);
  settingsRef.current = settings;
  const wakeBusyRef = useRef(false);
  const pendingFollowUpRef = useRef(false);
  const isFollowUpSpeechRef = useRef(false);

  const reload = useCallback(async () => {
    const [s, creds, brainCfg] = await Promise.all([loadSettings(db), getAiCredentials(), getBrainConfig()]);
    setSettings(s);
    setHasApiKey(creds.hasAnyKey || brainCfg.configured);
    if (FridayNotifications) {
      FridayNotifications.setBossName(s.profile.userName.trim() || 'Boss');
      if (s.onboardingDone && s.backgroundEnabled && !FridayNotifications.isBackgroundServiceRunning()) {
        FridayNotifications.startBackgroundService();
      }
      if (brainCfg.configured) {
        FridayNotifications.scheduleBrainSync();
      } else {
        FridayNotifications.cancelBrainSync();
      }
    }
    if (brainCfg.configured && s.onboardingDone) {
      void migrateLocalMemoriesToBrain(db).catch(() => {});
      void syncBrainNow(db, s, { speakOutbox: true });
    }
  }, [db]);

  useEffect(() => {
    reload();
  }, [reload]);

  // Confirm cards created by the headless wake runner while the UI was closed.
  const restoreParkedCards = useCallback(async () => {
    const parked = await takeParkedCards(db).catch(() => ({ replies: [], actions: [] }));
    if (parked.replies.length) setIslandPendingReplies((prev) => [...prev, ...parked.replies]);
    if (parked.actions.length) setIslandBrainActions((prev) => [...prev, ...parked.actions]);
  }, [db]);

  useEffect(() => {
    void restoreParkedCards();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void restoreParkedCards();
    });
    return () => sub.remove();
  }, [restoreParkedCards]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && settingsRef.current?.onboardingDone) {
        void syncBrainNow(db, settingsRef.current, { speakOutbox: true });
      }
    });
    return () => sub.remove();
  }, [db]);

  const handleVoiceClip = useCallback(
    async (base64Wav: string, isWake: boolean, isFollowUp = false) => {
      if (wakeBusyRef.current) return;
      const current = settingsRef.current;
      if (!current || !current.onboardingDone) return;
      const creds = await getAiCredentials();
      if (!creds.hasAnyKey) return;

      const outsideApp = AppState.currentState !== 'active';
      wakeBusyRef.current = true;
      setAssistantPhase('thinking');
      if (outsideApp) {
        FridayNotifications?.showIsland('thinking', '', 0);
      }

      try {
        const res = await askFridayFromAudio({
          db,
          creds,
          settings: current,
          base64Wav,
          isWake,
          isFollowUp,
        });
        if (res.ignored) {
          setAssistantPhase('idle');
          if (outsideApp) FridayNotifications?.hideIsland();
          return;
        }

        setChatVersion((v) => v + 1);
        if (res.pendingReplies.length > 0) {
          setIslandPendingReplies((prev) => [...prev, ...res.pendingReplies]);
        }
        if (res.actions?.length) {
          setIslandBrainActions((prev) => [...prev, ...res.actions!]);
        }

        const allowFollowUp = Boolean(res.askTask && !isFollowUp);
        pendingFollowUpRef.current = allowFollowUp;
        setAssistantPhase('speaking');
        if (outsideApp || isWake) {
          FridayNotifications?.showIsland(
            'speaking',
            '',
            allowFollowUp ? 0 : 4000,
          );
        }
        await speak(res.text);

        if (!allowFollowUp) {
          setTimeout(() => setAssistantPhase('idle'), 600);
        }
      } catch (e) {
        console.warn('[FRIDAY voice error]', (e as Error)?.message ?? e);
        setAssistantPhase('idle');
        if (outsideApp) FridayNotifications?.hideIsland();
      } finally {
        wakeBusyRef.current = false;
      }
    },
    [db],
  );

  useEffect(() => {
    const wakeStateSub = FridayNotifications?.addListener('onWakeState', ({ phase }) => {
      if (!wakeBusyRef.current) {
        setAssistantPhase(phase);
      }
    });
    const wakeSub = FridayNotifications?.addListener('onWakeAudio', ({ base64Wav }) => {
      void handleVoiceClip(base64Wav, true, false);
    });
    const ttsDoneSub = FridayNotifications?.addListener('onTtsDone', () => {
      if (pendingFollowUpRef.current) {
        pendingFollowUpRef.current = false;
        isFollowUpSpeechRef.current = true;
        setTimeout(() => {
          if (AppState.currentState !== 'active') {
            FridayNotifications?.showIsland('listening', '', 0);
          }
          setAssistantPhase('listening');
          FridayNotifications?.startListening();
        }, 200);
      } else if (AppState.currentState !== 'active') {
        setTimeout(() => FridayNotifications?.hideIsland(), 600);
      }
    });
    const speechSub = FridayNotifications?.addListener('onSpeechAudio', ({ base64Wav }) => {
      if (AppState.currentState !== 'active' || isFollowUpSpeechRef.current) {
        const follow = isFollowUpSpeechRef.current;
        isFollowUpSpeechRef.current = false;
        void handleVoiceClip(base64Wav, false, follow);
      }
    });
    const errSub = FridayNotifications?.addListener('onSpeechError', () => {
      isFollowUpSpeechRef.current = false;
      pendingFollowUpRef.current = false;
      setAssistantPhase('idle');
      if (AppState.currentState !== 'active') FridayNotifications?.hideIsland();
    });
    return () => {
      wakeStateSub?.remove();
      wakeSub?.remove();
      ttsDoneSub?.remove();
      speechSub?.remove();
      errSub?.remove();
    };
  }, [handleVoiceClip]);

  return (
    <AppContext.Provider
      value={{
        settings,
        hasApiKey,
        chatVersion,
        assistantPhase,
        setAssistantPhase,
        islandPendingReplies,
        clearIslandPendingReplies: () => setIslandPendingReplies([]),
        islandBrainActions,
        clearIslandBrainActions: () => setIslandBrainActions([]),
        reload,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}
