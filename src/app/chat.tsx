// FRIDAY's pure Siri-style voice & animation HUD (no chat history scrollback).

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { router, useFocusEffect } from 'expo-router';
import FridayNotifications, { type PermissionStatuses } from '../../modules/friday-notifications';
import { askFriday, askFridayFromAudio } from '../ai/assistant';
import { runProactiveBriefing } from '../ai/briefing';
import type { PendingReplyAction } from '../ai/tools';
import { OnboardingFlow } from '../components/OnboardingFlow';
import { FeedbackRow } from '../components/MindCards';
import { SiriOrb } from '../components/SiriOrb';
import { useApp } from '../lib/AppContext';
import { getRecentMessages } from '../lib/db';
import type { BrainDeviceAction } from '../lib/brain';
import { executeBrainAction } from '../lib/deviceActions';
import { nativeAvailable, saveSentReply, sendQuickReply, setConversationStatus } from '../lib/messages';
import {
  getPermissionStatuses,
  getPhoneSnapshot,
  requestPhonePermissions,
  syncAllPhoneActivity,
} from '../lib/phone';
import { getAiCredentials, getBrainConfig } from '../lib/settings';
import { speak, stopSpeaking } from '../lib/speech';
import { useTheme, type Theme } from '../lib/theme';

type ReplyCard = PendingReplyAction & { id: string; draft: string; sending?: boolean; sent?: boolean; error?: string };
type ActionCard = BrainDeviceAction & { id: string; running?: boolean; doneText?: string; error?: string };

const QUICK_COMMANDS = [
  'Brief me',
  'Call Mummy',
  'Check WhatsApp messages',
  'Search cricket news',
];

export default function AssistantHudScreen() {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const {
    settings,
    hasApiKey,
    chatVersion,
    assistantPhase,
    setAssistantPhase,
    islandPendingReplies,
    clearIslandPendingReplies,
    islandBrainActions,
    clearIslandBrainActions,
    reload,
  } = useApp();

  const [latestReply, setLatestReply] = useState<string>('');
  const [latestMessageId, setLatestMessageId] = useState<number | null>(null);
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<string>('');
  const [replyCards, setReplyCards] = useState<ReplyCard[]>([]);
  const [actionCards, setActionCards] = useState<ActionCard[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [perms, setPerms] = useState<PermissionStatuses>(() => getPermissionStatuses());
  const [counts, setCounts] = useState({ msgs: 0, missed: 0, reminders: 0 });

  const abortRef = useRef<AbortController | null>(null);
  const autoBriefedRef = useRef(false);
  const orbListeningRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const loadLatestOnly = useCallback(async () => {
    const rows = await getRecentMessages(db, 10);
    const lastModel = [...rows].reverse().find((r) => r.role === 'model' && r.display_text);
    if (lastModel?.display_text) {
      setLatestReply(lastModel.display_text);
    }
  }, [db]);

  const refreshPhoneState = useCallback(async () => {
    setPerms(getPermissionStatuses());
    await syncAllPhoneActivity(db, settings?.profile.userName);
    const snap = await getPhoneSnapshot(db);
    setCounts({
      msgs: snap.openConversations.reduce((acc, c) => acc + c.messages.length, 0),
      missed: snap.unseenMissedCalls.length,
      reminders: snap.pendingReminders.length,
    });
    return snap;
  }, [db, settings?.profile.userName]);

  const triggerBriefing = useCallback(
    async (force = false) => {
      if (!settings || busy) return;
      setBusy(true);
      setReplyError('');
      setAssistantPhase('thinking');
      try {
        const creds = await getAiCredentials();
        const text = await runProactiveBriefing({ db, creds, settings, force });
        if (text) {
          setLatestReply(text);
          if (settings.speakReplies) {
            setAssistantPhase('speaking');
            await speak(text);
          }
        }
        await refreshPhoneState();
      } finally {
        setBusy(false);
        setTimeout(() => setAssistantPhase('idle'), 1200);
      }
    },
    [busy, db, refreshPhoneState, setAssistantPhase, settings],
  );

  useEffect(() => {
    loadLatestOnly();
  }, [loadLatestOnly, chatVersion]);

  useEffect(() => {
    if (islandPendingReplies.length > 0) {
      setReplyCards((prev) => [
        ...prev,
        ...islandPendingReplies.map((r, i) => ({ ...r, id: `irc${Date.now()}-${i}`, draft: r.replyText })),
      ]);
      clearIslandPendingReplies();
    }
  }, [clearIslandPendingReplies, islandPendingReplies]);

  useEffect(() => {
    if (islandBrainActions.length > 0) {
      setActionCards((prev) => [
        ...prev,
        ...islandBrainActions.map((a, i) => ({ ...a, id: `iba${Date.now()}-${i}` })),
      ]);
      clearIslandBrainActions();
    }
  }, [clearIslandBrainActions, islandBrainActions]);

  useEffect(() => {
    if (!settings || !settings.onboardingDone || autoBriefedRef.current) return;
    autoBriefedRef.current = true;
    (async () => {
      const snap = await refreshPhoneState();
      if (snap.unseenMissedCalls.length > 0 || snap.openConversations.length > 0) {
        const creds = await getAiCredentials();
        const text = await runProactiveBriefing({ db, creds, settings, force: false });
        if (text) {
          setLatestReply(text);
          if (settings.speakReplies) await speak(text);
          await refreshPhoneState();
        }
      }
    })();
  }, [db, refreshPhoneState, settings]);

  useEffect(() => {
    const mSub = FridayNotifications?.addListener('onMessages', () => refreshPhoneState());
    const cSub = FridayNotifications?.addListener('onCalls', () => refreshPhoneState());
    const eSub = FridayNotifications?.addListener('onPhoneEvents', () => refreshPhoneState());
    const sSub = FridayNotifications?.addListener('onSpeechAudio', async ({ base64Wav }) => {
      if (AppState.currentState !== 'active' || !orbListeningRef.current) return;
      orbListeningRef.current = false;
      const currentSettings = settingsRef.current;
      if (!currentSettings) {
        setAssistantPhase('idle');
        return;
      }
      const [creds, brainCfg] = await Promise.all([getAiCredentials(), getBrainConfig()]);
      if (!creds.hasAnyKey && !brainCfg.configured) {
        setAssistantPhase('idle');
        router.push('/settings');
        return;
      }

      setBusy(true);
      setReplyError('');
      setAssistantPhase('thinking');
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await askFridayFromAudio({
          db,
          creds,
          settings: currentSettings,
          base64Wav,
          isWake: false,
          signal: controller.signal,
        });
        if (!res.ignored && res.text) {
          setLatestReply(res.text);
          setLatestMessageId(res.messageId ?? null);
          setFeedbackToast(null);
        }
        await refreshPhoneState();
        if (res.pendingReplies.length > 0) {
          setReplyCards((prev) => [
            ...prev,
            ...res.pendingReplies.map((r, i) => ({ ...r, id: `rc${Date.now()}-${i}`, draft: r.replyText })),
          ]);
        }
        if (res.actions?.length) {
          setActionCards((prev) => [
            ...prev,
            ...res.actions!.map((a, i) => ({ ...a, id: `ba${Date.now()}-${i}` })),
          ]);
        }
        if (currentSettings.speakReplies && res.text && !res.ignored) {
          setAssistantPhase('speaking');
          await speak(res.text);
        }
      } catch (e) {
        setReplyError((e as Error).message);
      } finally {
        setBusy(false);
        abortRef.current = null;
        setTimeout(() => setAssistantPhase('idle'), 1200);
      }
    });
    const errSub = FridayNotifications?.addListener('onSpeechError', ({ message }) => {
      orbListeningRef.current = false;
      setAssistantPhase('idle');
      setReplyError(message);
    });
    return () => {
      mSub?.remove();
      cSub?.remove();
      eSub?.remove();
      sSub?.remove();
      errSub?.remove();
    };
  }, [db, refreshPhoneState, setAssistantPhase]);

  useFocusEffect(
    useCallback(() => {
      reload();
      refreshPhoneState();
    }, [refreshPhoneState, reload]),
  );

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || busy || !settings) return;
    const [creds, brainCfg] = await Promise.all([getAiCredentials(), getBrainConfig()]);
    if (!creds.hasAnyKey && !brainCfg.configured) {
      router.push('/settings');
      return;
    }

    stopSpeaking();
    setInput('');
    setReplyError('');
    setFeedbackToast(null);
    setBusy(true);
    setAssistantPhase('thinking');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await askFriday({ db, creds, settings, userText: text, signal: controller.signal });
      setLatestReply(res.text);
      setLatestMessageId(res.messageId ?? null);
      await refreshPhoneState();
      if (res.pendingReplies.length > 0) {
        setReplyCards((prev) => [
          ...prev,
          ...res.pendingReplies.map((r, i) => ({ ...r, id: `rc${Date.now()}-${i}`, draft: r.replyText })),
        ]);
      }
      if (res.actions?.length) {
        setActionCards((prev) => [
          ...prev,
          ...res.actions!.map((a, i) => ({ ...a, id: `ba${Date.now()}-${i}` })),
        ]);
      }
      if (settings.speakReplies) {
        setAssistantPhase('speaking');
        await speak(res.text);
      }
    } catch (e) {
      setReplyError((e as Error).message);
    } finally {
      setBusy(false);
      abortRef.current = null;
      setTimeout(() => setAssistantPhase('idle'), 1200);
    }
  };

  const handleOrbPress = async () => {
    if (!FridayNotifications) return;
    FridayNotifications.muteWakeMinutes(0); // Unmute immediately if previously muted.
    if (assistantPhase === 'listening') {
      orbListeningRef.current = true;
      FridayNotifications.stopListening();
      setAssistantPhase('thinking');
      return;
    }
    if (assistantPhase === 'speaking') {
      stopSpeaking();
      setAssistantPhase('idle');
      return;
    }
    if (busy) return;

    stopSpeaking();
    setReplyError('');
    let status = getPermissionStatuses();
    if (!status.recordAudio) {
      status = await requestPhonePermissions();
      setPerms(status);
    }
    if (!status.recordAudio) {
      setReplyError('Microphone permission is needed.');
      return;
    }
    const ok = FridayNotifications.startListening();
    orbListeningRef.current = ok;
    setAssistantPhase(ok ? 'listening' : 'idle');
  };

  const runActionCard = async (card: ActionCard) => {
    setActionCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, running: true, error: undefined } : c)));
    try {
      const res = await executeBrainAction(db, card);
      setActionCards((prev) =>
        prev.map((c) =>
          c.id === card.id
            ? { ...c, running: false, ...(res.ok ? { doneText: res.summary } : { error: res.summary }) }
            : c,
        ),
      );
      await refreshPhoneState();
    } catch (e) {
      setActionCards((prev) =>
        prev.map((c) => (c.id === card.id ? { ...c, running: false, error: (e as Error).message } : c)),
      );
    }
  };

  const sendReplyCard = async (card: ReplyCard) => {
    const clean = card.draft.trim();
    if (!clean) return;
    setReplyCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, sending: true, error: undefined } : c)));
    try {
      await sendQuickReply(card.notifKey, clean);
      await saveSentReply(db, {
        app: card.app,
        conversation: card.conversation,
        incomingText: card.incomingPreview,
        replyText: clean,
        wasEdited: clean !== card.replyText,
      });
      await setConversationStatus(db, card.app, card.conversation, 'replied');
      setReplyCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, sending: false, sent: true } : c)));
      await refreshPhoneState();
    } catch (e) {
      setReplyCards((prev) =>
        prev.map((c) => (c.id === card.id ? { ...c, sending: false, error: (e as Error).message } : c)),
      );
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
    stopSpeaking();
    setAssistantPhase('idle');
  };

  const missingRuntime =
    nativeAvailable && (!perms.notificationAccess || !perms.phoneState || !perms.callLog || !perms.contacts || !perms.callPhone);

  const fixPermissions = async () => {
    const next = await requestPhonePermissions();
    setPerms(next);
    if (!next.notificationAccess) {
      FridayNotifications?.openPermissionSettings();
    } else if (!next.overlay) {
      FridayNotifications?.openOverlaySettings();
    }
  };

  if (settings && !settings.onboardingDone) {
    return <OnboardingFlow settings={settings} onDone={reload} />;
  }

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <View style={s.header}>
        <Text style={s.title}>FRIDAY</Text>
        <Pressable onPress={() => triggerBriefing(true)} disabled={busy} style={s.briefBtn} accessibilityRole="button">
          <Text style={s.briefBtnText}>Brief me</Text>
        </Pressable>
      </View>

      <View style={s.statusStrip}>
        <Pressable onPress={() => router.push('/inbox')} style={s.pill}>
          <Text style={s.pillText}>{counts.msgs} msgs</Text>
        </Pressable>
        <Pressable onPress={() => send('Who called me today?')} style={s.pill}>
          <Text style={s.pillText}>{counts.missed} missed</Text>
        </Pressable>
        <Pressable onPress={() => send('What reminders do I have?')} style={s.pill}>
          <Text style={s.pillText}>{counts.reminders} tasks</Text>
        </Pressable>
        {nativeAvailable && (
          <Pressable
            onPress={() => (perms.overlay ? FridayNotifications?.showIsland('speaking', '', 3000) : FridayNotifications?.openOverlaySettings())}
            style={[s.pill, perms.overlay && s.pillActive]}
          >
            <Text style={[s.pillText, perms.overlay && s.pillTextActive]}>{perms.overlay ? 'Island ✓' : 'Enable Island'}</Text>
          </Pressable>
        )}
      </View>

      {!hasApiKey && (
        <Pressable style={s.banner} onPress={() => router.push('/settings')} accessibilityRole="button">
          <Text style={s.bannerText}>Add your Groq or Gemini API key in Settings to wake me up →</Text>
        </Pressable>
      )}

      {(missingRuntime || (nativeAvailable && !perms.overlay)) && (
        <Pressable style={s.permBanner} onPress={fixPermissions} accessibilityRole="button">
          <Text style={s.permBannerText}>
            {missingRuntime
              ? 'Tap to enable Calls, Contacts, Notification & Direct Dial access →'
              : 'Tap to enable Dynamic Island (“Display over other apps”) →'}
          </Text>
        </Pressable>
      )}

      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={s.stage} keyboardShouldPersistTaps="handled">
          <SiriOrb phase={assistantPhase} onPress={handleOrbPress} />

          {busy && (
            <View style={s.thinking}>
              <ActivityIndicator color={t.accent} />
              <Text style={s.thinkingText}>Working on it…</Text>
              <Pressable onPress={cancel} hitSlop={10}>
                <Text style={s.cancel}>Stop</Text>
              </Pressable>
            </View>
          )}

          {replyError ? (
            <View style={s.errorBox}>
              <Text style={s.errorText}>{replyError}</Text>
            </View>
          ) : latestReply ? (
            <View style={s.responseCard}>
              <Pressable onLongPress={() => speak(latestReply)}>
                <Text style={s.responseText}>{latestReply}</Text>
              </Pressable>
              {latestMessageId != null ? (
                <View style={{ marginTop: 8, alignItems: 'center' }}>
                  <FeedbackRow
                    t={t}
                    target="chat"
                    id={latestMessageId}
                    onDone={(applied) => setFeedbackToast(applied)}
                  />
                  {feedbackToast ? <Text style={[s.thinkingText, { marginTop: 6, fontSize: 12 }]}>{feedbackToast}</Text> : null}
                </View>
              ) : null}
            </View>
          ) : (
            <View style={s.chips}>
              {QUICK_COMMANDS.map((p) => (
                <Pressable key={p} style={s.chip} onPress={() => send(p)}>
                  <Text style={s.chipText}>{p}</Text>
                </Pressable>
              ))}
            </View>
          )}

          {actionCards.map((card) => (
            <View key={card.id} style={s.replyCard}>
              <View style={s.replyCardTop}>
                <Text style={s.replyCardTitle}>
                  {card.type === 'call'
                    ? `Call ${card.contact ?? ''}`
                    : card.type === 'open_app'
                      ? `Open ${card.app ?? 'app'}`
                      : card.type === 'send_whatsapp'
                        ? `WhatsApp ${card.contact ?? ''}`
                        : `Mute voice (${card.minutes ?? 10}m)`}
                </Text>
                <Pressable onPress={() => setActionCards((prev) => prev.filter((c) => c.id !== card.id))}>
                  <Text style={s.mutedAction}>Dismiss</Text>
                </Pressable>
              </View>
              {card.type === 'send_whatsapp' && (
                <TextInput
                  style={s.replyInput}
                  value={card.message ?? ''}
                  editable={!card.doneText && !card.running}
                  onChangeText={(txt) =>
                    setActionCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, message: txt } : c)))
                  }
                  multiline
                />
              )}
              {card.error ? <Text style={s.errorText}>{card.error}</Text> : null}
              {card.doneText ? (
                <Text style={s.sentText}>{card.doneText}</Text>
              ) : (
                <Pressable
                  style={[s.sendCardBtn, card.running && s.sendDisabled]}
                  disabled={card.running}
                  onPress={() => runActionCard(card)}
                >
                  <Text style={s.sendText}>{card.running ? 'Running…' : 'Confirm'}</Text>
                </Pressable>
              )}
            </View>
          ))}

          {replyCards.map((card) => (
            <View key={card.id} style={s.replyCard}>
              <View style={s.replyCardTop}>
                <Text style={s.replyCardTitle}>
                  Reply to {card.conversation} ({card.appLabel})
                </Text>
                <Pressable onPress={() => setReplyCards((prev) => prev.filter((c) => c.id !== card.id))}>
                  <Text style={s.mutedAction}>Dismiss</Text>
                </Pressable>
              </View>
              {card.incomingPreview ? <Text style={s.replyPreview}>“{card.incomingPreview}”</Text> : null}
              <TextInput
                style={s.replyInput}
                value={card.draft}
                editable={!card.sent && !card.sending}
                onChangeText={(txt) =>
                  setReplyCards((prev) => prev.map((c) => (c.id === card.id ? { ...c, draft: txt } : c)))
                }
                multiline
              />
              {card.error ? <Text style={s.errorText}>{card.error}</Text> : null}
              {card.sent ? (
                <Text style={s.sentText}>Sent ✓</Text>
              ) : (
                <Pressable
                  style={[s.sendCardBtn, (!card.canReply || card.sending) && s.sendDisabled]}
                  disabled={!card.canReply || card.sending}
                  onPress={() => sendReplyCard(card)}
                >
                  <Text style={s.sendText}>
                    {card.sending ? 'Sending…' : card.canReply ? 'Send now' : 'Notification expired'}
                  </Text>
                </Pressable>
              )}
            </View>
          ))}
        </ScrollView>

        <View style={s.inputRow}>
          <TextInput
            style={s.input}
            value={input}
            onChangeText={setInput}
            placeholder="Command FRIDAY (open app, reply, search web)…"
            placeholderTextColor={t.muted}
            editable={!busy}
            onSubmitEditing={() => send()}
          />
          <Pressable
            style={[s.send, (!input.trim() || busy) && s.sendDisabled]}
            onPress={() => send()}
            disabled={!input.trim() || busy}
            accessibilityRole="button"
          >
            <Text style={s.sendText}>Go</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = (t: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: '#050912' },
    flex: { flex: 1 },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 18,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: '#1E293B',
    },
    title: { color: '#38BDF8', fontSize: 20, fontWeight: '800', letterSpacing: 5 },
    briefBtn: { backgroundColor: '#0E172A', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: '#38BDF8' },
    briefBtnText: { color: '#38BDF8', fontSize: 12, fontWeight: '700' },
    statusStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: '#1E293B',
    },
    pill: { backgroundColor: '#0E1626', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5, borderWidth: StyleSheet.hairlineWidth, borderColor: '#1E293B' },
    pillActive: { borderColor: '#38BDF8', backgroundColor: '#132238' },
    pillText: { color: '#CBD5E1', fontSize: 12, fontWeight: '600' },
    pillTextActive: { color: '#38BDF8' },
    banner: { backgroundColor: '#132238', padding: 10, marginHorizontal: 14, marginTop: 8, borderRadius: 10 },
    bannerText: { color: '#38BDF8', fontWeight: '600' },
    permBanner: { backgroundColor: '#0E1626', padding: 10, marginHorizontal: 14, marginTop: 8, borderRadius: 10, borderWidth: 1, borderColor: '#38BDF8' },
    permBannerText: { color: '#E2E8F0', fontSize: 12.5, lineHeight: 18 },
    stage: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 16, gap: 16 },
    responseCard: {
      width: '100%',
      backgroundColor: 'rgba(15, 23, 42, 0.85)',
      borderRadius: 18,
      paddingHorizontal: 16,
      paddingVertical: 14,
      borderWidth: 1,
      borderColor: 'rgba(56, 189, 248, 0.28)',
    },
    responseText: { color: '#F1F5F9', fontSize: 15.5, lineHeight: 22, textAlign: 'center' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, width: '100%' },
    chip: { backgroundColor: '#0E1626', borderRadius: 16, paddingHorizontal: 13, paddingVertical: 8, borderWidth: 1, borderColor: '#1E293B' },
    chipText: { color: '#38BDF8', fontSize: 13, fontWeight: '600' },
    thinking: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    thinkingText: { color: '#94A3B8', fontWeight: '600' },
    cancel: { color: '#FB7185', fontWeight: '700' },
    errorBox: { width: '100%', backgroundColor: '#1E1018', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#FB7185' },
    errorText: { color: '#FB7185', fontSize: 13.5, textAlign: 'center' },
    replyCard: { width: '100%', backgroundColor: '#0E1626', borderRadius: 14, padding: 12, gap: 8, borderWidth: 1, borderColor: '#38BDF8' },
    replyCardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    replyCardTitle: { color: '#38BDF8', fontWeight: '700', fontSize: 14 },
    mutedAction: { color: '#94A3B8', fontSize: 13 },
    replyPreview: { color: '#94A3B8', fontStyle: 'italic', fontSize: 13 },
    replyInput: { backgroundColor: '#152036', color: '#F1F5F9', borderRadius: 10, padding: 10, fontSize: 15, minHeight: 42 },
    sendCardBtn: { backgroundColor: '#38BDF8', borderRadius: 10, paddingVertical: 10, alignItems: 'center' },
    sentText: { color: '#3fb950', fontWeight: '700' },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      padding: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: '#1E293B',
      backgroundColor: '#050912',
    },
    input: {
      flex: 1,
      height: 44,
      backgroundColor: '#0E1626',
      color: '#F1F5F9',
      borderRadius: 22,
      paddingHorizontal: 16,
      fontSize: 15,
      borderWidth: 1,
      borderColor: '#1E293B',
    },
    send: { backgroundColor: '#38BDF8', borderRadius: 22, paddingHorizontal: 18, height: 44, justifyContent: 'center' },
    sendDisabled: { opacity: 0.4 },
    sendText: { color: '#00131f', fontWeight: '800' },
  });
