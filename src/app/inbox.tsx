// Inbox: messages FRIDAY captured from notifications, with drafted replies.

import { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { router, useFocusEffect } from 'expo-router';
import FridayNotifications from '../../modules/friday-notifications';
import { draftReply } from '../ai/replies';
import {
  appName,
  nativeAvailable,
  saveSentReply,
  sendQuickReply,
  setConversationStatus,
  type Conversation,
} from '../lib/messages';
import { getAiCredentials } from '../lib/settings';
import { useApp } from '../lib/AppContext';
import { useIncomingMessages } from '../lib/useIncomingMessages';
import { useTheme, type Theme } from '../lib/theme';

export default function InboxScreen() {
  const t = useTheme();
  const s = styles(t);
  const { conversations, refresh } = useIncomingMessages();
  const [permission, setPermission] = useState(false);

  useFocusEffect(
    useCallback(() => {
      setPermission(FridayNotifications?.isPermissionGranted() ?? false);
      refresh();
    }, [refresh]),
  );

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <View style={s.header}>
        <Text style={s.title}>Inbox</Text>
        <Pressable onPress={refresh} hitSlop={10} accessibilityRole="button">
          <Text style={s.muted}>Refresh</Text>
        </Pressable>
      </View>

      {!nativeAvailable ? (
        <Notice t={t} title="Needs the FRIDAY app build" text="Reading messages doesn't work in Expo Go. Install the development build (npx expo run:android) to use the Inbox." />
      ) : !permission ? (
        <Notice
          t={t}
          title="Give FRIDAY notification access"
          text="FRIDAY reads new messages from your notifications (only the apps you choose in Settings → Messages). Nothing is read until you allow it."
          action="Open settings"
          onAction={() => FridayNotifications?.openPermissionSettings()}
        />
      ) : (
        <FlatList
          data={conversations}
          keyExtractor={(c) => `${c.app}|${c.conversation}`}
          contentContainerStyle={s.list}
          ListEmptyComponent={
            <Text style={[s.muted, s.empty]}>No new messages. New WhatsApp/SMS messages will show up here as they arrive.</Text>
          }
          renderItem={({ item }) => <ConversationCard conversation={item} onDone={refresh} />}
        />
      )}
    </SafeAreaView>
  );
}

function Notice({ t, title, text, action, onAction }: { t: Theme; title: string; text: string; action?: string; onAction?: () => void }) {
  const s = styles(t);
  return (
    <View style={s.notice}>
      <Text style={s.noticeTitle}>{title}</Text>
      <Text style={s.muted}>{text}</Text>
      {action && (
        <Pressable style={s.primary} onPress={onAction} accessibilityRole="button">
          <Text style={s.primaryText}>{action}</Text>
        </Pressable>
      )}
    </View>
  );
}

function ConversationCard({ conversation: c, onDone }: { conversation: Conversation; onDone: () => void }) {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const { settings } = useApp();

  const [summary, setSummary] = useState('');
  const [draft, setDraft] = useState('');
  const [original, setOriginal] = useState('');
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState<'draft' | 'send' | null>(null);
  const [error, setError] = useState('');

  const suggest = async () => {
    if (!settings) return;
    const creds = await getAiCredentials();
    if (!creds.hasAnyKey) return router.push('/settings');
    setBusy('draft');
    setError('');
    try {
      const d = await draftReply({ db, creds, settings, conversation: c, hint: hint.trim() || undefined });
      setSummary(d.summary);
      setDraft(d.reply);
      setOriginal(d.reply);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setBusy('send');
    setError('');
    try {
      await sendQuickReply(c.latestKey, text);
      await saveSentReply(db, {
        app: c.app,
        conversation: c.conversation,
        incomingText: c.messages.map((m) => m.text).join('\n'),
        replyText: text,
        wasEdited: text !== original,
      });
      await setConversationStatus(db, c.app, c.conversation, 'replied');
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const ignore = async () => {
    await setConversationStatus(db, c.app, c.conversation, 'ignored');
    onDone();
  };

  return (
    <View style={s.card}>
      <View style={s.cardHeader}>
        <Text style={s.conv} numberOfLines={1}>
          {c.conversation}
        </Text>
        <Text style={s.app}>{appName(c.app)}</Text>
      </View>

      {c.messages.slice(-5).map((m) => (
        <Text key={m.id} style={s.msg}>
          {c.isGroup ? <Text style={s.sender}>{m.sender}: </Text> : null}
          {m.text}
        </Text>
      ))}
      {c.messages.length > 5 && <Text style={s.muted}>+{c.messages.length - 5} earlier</Text>}

      {summary ? <Text style={s.summary}>FRIDAY: {summary}</Text> : null}

      {draft ? (
        <TextInput style={s.input} value={draft} onChangeText={setDraft} multiline accessibilityLabel="Reply draft" />
      ) : (
        <TextInput
          style={s.input}
          value={hint}
          onChangeText={setHint}
          placeholder="Optional: tell FRIDAY what to say (e.g. “say I'll call later”)"
          placeholderTextColor={t.muted}
        />
      )}

      {error ? <Text style={s.error}>{error}</Text> : null}
      {!c.canReply && <Text style={s.muted}>This notification has no reply button — copy the draft and reply in the app.</Text>}

      <View style={s.actions}>
        <Pressable onPress={ignore} style={s.secondary} accessibilityRole="button">
          <Text style={s.secondaryText}>Ignore</Text>
        </Pressable>
        <Pressable onPress={suggest} style={s.secondary} disabled={busy !== null} accessibilityRole="button">
          {busy === 'draft' ? <ActivityIndicator color={t.accent} /> : <Text style={s.secondaryText}>{draft ? 'Redo' : 'Suggest reply'}</Text>}
        </Pressable>
        {draft ? (
          <Pressable onPress={send} style={[s.primary, s.flex]} disabled={busy !== null || !c.canReply} accessibilityRole="button">
            {busy === 'send' ? <ActivityIndicator color="#00131f" /> : <Text style={s.primaryText}>Send</Text>}
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = (t: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.bg },
    flex: { flex: 1 },
    header: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.border,
    },
    title: { color: t.text, fontSize: 22, fontWeight: '800' },
    muted: { color: t.muted, lineHeight: 20 },
    empty: { textAlign: 'center', marginTop: 40, paddingHorizontal: 24 },
    list: { padding: 12, gap: 12 },
    notice: { margin: 16, padding: 16, borderRadius: 12, backgroundColor: t.surface, gap: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    noticeTitle: { color: t.text, fontSize: 17, fontWeight: '700' },
    card: { backgroundColor: t.surface, borderRadius: 14, padding: 14, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
    conv: { color: t.text, fontWeight: '700', fontSize: 16, flex: 1 },
    app: { color: t.accent, fontSize: 12, fontWeight: '600' },
    msg: { color: t.text, lineHeight: 21 },
    sender: { fontWeight: '700' },
    summary: { color: t.accent, fontStyle: 'italic' },
    input: {
      backgroundColor: t.surfaceAlt,
      color: t.text,
      borderRadius: 10,
      padding: 10,
      minHeight: 44,
      fontSize: 15,
      textAlignVertical: 'top',
    },
    error: { color: t.danger },
    actions: { flexDirection: 'row', gap: 8, alignItems: 'center' },
    primary: { backgroundColor: t.accent, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 16, alignItems: 'center' },
    primaryText: { color: '#00131f', fontWeight: '700' },
    secondary: { borderWidth: 1, borderColor: t.border, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center', minWidth: 70 },
    secondaryText: { color: t.text, fontWeight: '600' },
  });
