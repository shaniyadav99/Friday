// Chat with FRIDAY.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { router, useFocusEffect } from 'expo-router';
import { askFriday } from '../ai/assistant';
import { clearMessages, getRecentMessages } from '../lib/db';
import { getApiKey } from '../lib/settings';
import { speak, stopSpeaking } from '../lib/speech';
import { useApp } from '../lib/AppContext';
import { useTheme, type Theme } from '../lib/theme';

type ChatItem = { id: string; role: 'user' | 'model' | 'error'; text: string };

export default function ChatScreen() {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const { settings, hasApiKey, reload } = useApp();

  const [items, setItems] = useState<ChatItem[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<FlatList<ChatItem>>(null);

  const loadChat = useCallback(async () => {
    const rows = await getRecentMessages(db, 200);
    setItems(
      rows
        .filter((r) => r.display_text)
        .map((r) => ({ id: String(r.id), role: r.role, text: r.display_text! })),
    );
  }, [db]);

  useEffect(() => {
    loadChat();
  }, [loadChat]);

  // Settings/profile may have changed on another tab.
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const send = async () => {
    const text = input.trim();
    if (!text || busy || !settings) return;
    const apiKey = await getApiKey();
    if (!apiKey) {
      router.push('/settings');
      return;
    }

    setInput('');
    setItems((prev) => [...prev, { id: `u${Date.now()}`, role: 'user', text }]);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const { text: answer } = await askFriday({ db, apiKey, settings, userText: text, signal: controller.signal });
      await loadChat();
      if (settings.speakReplies) speak(answer);
    } catch (e) {
      await loadChat();
      setItems((prev) => [...prev, { id: `e${Date.now()}`, role: 'error', text: (e as Error).message }]);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const cancel = () => {
    abortRef.current?.abort();
    stopSpeaking();
  };

  const clear = async () => {
    await clearMessages(db);
    setItems([]);
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <View style={s.header}>
        <Text style={s.title}>FRIDAY</Text>
        <Pressable onPress={clear} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear chat">
          <Text style={s.headerAction}>Clear</Text>
        </Pressable>
      </View>

      {!hasApiKey && (
        <Pressable style={s.banner} onPress={() => router.push('/settings')} accessibilityRole="button">
          <Text style={s.bannerText}>Add your Gemini API key in Settings to wake me up →</Text>
        </Pressable>
      )}

      <KeyboardAvoidingView style={s.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(i) => i.id}
          contentContainerStyle={s.list}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: true })}
          ListEmptyComponent={
            <View style={s.empty}>
              <Text style={s.emptyTitle}>Hello{settings?.profile.userName ? `, ${settings.profile.userName}` : ', Boss'}.</Text>
              <Text style={s.emptyText}>
                Try: “Remember my mom’s name is Sunita”, “What’s the weather?”, or “What do you know about me?”
              </Text>
              <Text style={s.emptyHint}>Tip: tap the mic on your keyboard to talk instead of typing.</Text>
            </View>
          }
          renderItem={({ item }) => (
            <Pressable
              onLongPress={() => item.role === 'model' && speak(item.text)}
              style={[s.bubble, item.role === 'user' ? s.userBubble : item.role === 'error' ? s.errorBubble : s.modelBubble]}
            >
              <Text style={item.role === 'user' ? s.userText : s.modelText}>{item.text}</Text>
            </Pressable>
          )}
        />

        {busy && (
          <View style={s.thinking}>
            <ActivityIndicator color={t.accent} />
            <Text style={s.thinkingText}>FRIDAY is thinking…</Text>
            <Pressable onPress={cancel} hitSlop={10} accessibilityRole="button">
              <Text style={s.cancel}>Stop</Text>
            </Pressable>
          </View>
        )}

        <View style={s.inputRow}>
          <TextInput
            style={s.input}
            value={input}
            onChangeText={setInput}
            placeholder="Ask FRIDAY…"
            placeholderTextColor={t.muted}
            multiline
            editable={!busy}
            onSubmitEditing={send}
          />
          <Pressable
            style={[s.send, (!input.trim() || busy) && s.sendDisabled]}
            onPress={send}
            disabled={!input.trim() || busy}
            accessibilityRole="button"
            accessibilityLabel="Send"
          >
            <Text style={s.sendText}>Send</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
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
    title: { color: t.accent, fontSize: 22, fontWeight: '800', letterSpacing: 4 },
    headerAction: { color: t.muted, fontSize: 15 },
    banner: { backgroundColor: t.surfaceAlt, padding: 12, margin: 12, borderRadius: 10 },
    bannerText: { color: t.accent, fontWeight: '600' },
    list: { padding: 12, gap: 8, flexGrow: 1 },
    empty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 10 },
    emptyTitle: { color: t.text, fontSize: 24, fontWeight: '700' },
    emptyText: { color: t.muted, textAlign: 'center', lineHeight: 20 },
    emptyHint: { color: t.muted, fontSize: 12, textAlign: 'center' },
    bubble: { maxWidth: '85%', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 10 },
    userBubble: { alignSelf: 'flex-end', backgroundColor: t.userBubble },
    modelBubble: { alignSelf: 'flex-start', backgroundColor: t.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    errorBubble: { alignSelf: 'flex-start', backgroundColor: t.surfaceAlt, borderWidth: 1, borderColor: t.danger },
    userText: { color: '#fff', fontSize: 16, lineHeight: 22 },
    modelText: { color: t.text, fontSize: 16, lineHeight: 22 },
    thinking: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 6 },
    thinkingText: { color: t.muted, flex: 1 },
    cancel: { color: t.danger, fontWeight: '600' },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 8,
      padding: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: t.border,
      backgroundColor: t.bg,
    },
    input: {
      flex: 1,
      maxHeight: 120,
      minHeight: 44,
      backgroundColor: t.surface,
      color: t.text,
      borderRadius: 22,
      paddingHorizontal: 16,
      paddingVertical: 10,
      fontSize: 16,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
    },
    send: { backgroundColor: t.accent, borderRadius: 22, paddingHorizontal: 18, height: 44, justifyContent: 'center' },
    sendDisabled: { opacity: 0.4 },
    sendText: { color: '#00131f', fontWeight: '700' },
  });
