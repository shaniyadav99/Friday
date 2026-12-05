// API key, model choice, voice.

import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useFocusEffect } from 'expo-router';
import { listModels, type ModelInfo } from '../ai/gemini';
import FridayNotifications from '../../modules/friday-notifications';
import { SUPPORTED_APPS } from '../lib/messages';
import {
  DEFAULT_MODEL,
  deleteApiKey,
  getApiKey,
  loadSettings,
  saveApiKey,
  saveModel,
  saveSpeakReplies,
} from '../lib/settings';
import { useApp } from '../lib/AppContext';
import { useTheme, type Theme } from '../lib/theme';

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const { reload } = useApp();

  const [keyInput, setKeyInput] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [speakReplies, setSpeakReplies] = useState(true);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [notifAccess, setNotifAccess] = useState(false);
  const [allowedApps, setAllowedApps] = useState<string[]>([]);
  const [announce, setAnnounce] = useState(false);

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const [settings, key] = await Promise.all([loadSettings(db), getApiKey()]);
        setModel(settings.model);
        setSpeakReplies(settings.speakReplies);
        setHasKey(Boolean(key));
        if (FridayNotifications) {
          setNotifAccess(FridayNotifications.isPermissionGranted());
          setAllowedApps(FridayNotifications.getAllowedApps());
          setAnnounce(FridayNotifications.getAnnounce());
        }
      })();
    }, [db]),
  );

  const toggleApp = (pkg: string, on: boolean) => {
    const next = on ? [...new Set([...allowedApps, pkg])] : allowedApps.filter((p) => p !== pkg);
    setAllowedApps(next);
    FridayNotifications?.setAllowedApps(next);
  };

  const toggleAnnounce = (on: boolean) => {
    setAnnounce(on);
    FridayNotifications?.setAnnounce(on);
  };

  const testAndLoad = async (key: string) => {
    setLoading(true);
    setStatus(null);
    try {
      const list = await listModels(key);
      setModels(list);
      setStatus({ ok: true, text: `Key works ✓ ${list.length} chat models available.` });
      return true;
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setLoading(false);
    }
  };

  const saveKey = async () => {
    const key = keyInput.trim();
    if (!key) return;
    if (await testAndLoad(key)) {
      await saveApiKey(key);
      setKeyInput('');
      setHasKey(true);
      await reload();
    }
  };

  const removeKey = () => {
    Alert.alert('Remove API key?', 'FRIDAY will stop answering until you add a key again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await deleteApiKey();
          setHasKey(false);
          setModels([]);
          setStatus(null);
          await reload();
        },
      },
    ]);
  };

  const loadModels = async () => {
    const key = await getApiKey();
    if (key) await testAndLoad(key);
  };

  const chooseModel = async (id: string) => {
    setModel(id);
    await saveModel(db, id);
    await reload();
  };

  const toggleSpeak = async (on: boolean) => {
    setSpeakReplies(on);
    await saveSpeakReplies(db, on);
    await reload();
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <Text style={s.h1}>Settings</Text>

        <Text style={s.h2}>Gemini API key</Text>
        <Text style={s.muted}>
          Create a free key at aistudio.google.com → Get API key. It’s stored encrypted on this phone only. Never share it.
        </Text>
        {hasKey ? (
          <View style={s.row}>
            <Text style={s.ok}>Key saved ✓</Text>
            <Pressable onPress={removeKey} accessibilityRole="button">
              <Text style={s.danger}>Remove</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <TextInput
              style={s.input}
              value={keyInput}
              onChangeText={setKeyInput}
              placeholder="Paste your API key"
              placeholderTextColor={t.muted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Pressable style={[s.button, !keyInput.trim() && s.disabled]} onPress={saveKey} disabled={!keyInput.trim() || loading}>
              <Text style={s.buttonText}>Test & save key</Text>
            </Pressable>
          </>
        )}

        {loading && <ActivityIndicator color={t.accent} style={s.spacer} />}
        {status && <Text style={status.ok ? s.ok : s.dangerText}>{status.text}</Text>}

        <Text style={[s.h2, s.section]}>Model</Text>
        <Text style={s.muted}>
          “Lite”/“Flash” models answer fastest. Big “Pro” models are smarter but can take minutes and have lower free limits.
        </Text>
        <Text style={s.current}>Current: {model}</Text>
        {hasKey && (
          <Pressable style={s.secondary} onPress={loadModels} accessibilityRole="button">
            <Text style={s.secondaryText}>{models.length ? 'Refresh model list' : 'Show available models'}</Text>
          </Pressable>
        )}
        {models.map((m) => (
          <Pressable
            key={m.id}
            onPress={() => chooseModel(m.id)}
            style={[s.model, m.id === model && s.modelActive]}
            accessibilityRole="radio"
            accessibilityState={{ selected: m.id === model }}
          >
            <Text style={s.modelName}>{m.displayName}</Text>
            <Text style={s.modelId}>{m.id}</Text>
          </Pressable>
        ))}

        <Text style={[s.h2, s.section]}>Voice</Text>
        <View style={s.row}>
          <Text style={s.text}>Read FRIDAY’s replies aloud</Text>
          <Switch value={speakReplies} onValueChange={toggleSpeak} />
        </View>
        <Text style={s.muted}>To talk to FRIDAY, tap the microphone on your keyboard. Hands-free “Hey FRIDAY” comes in a later phase.</Text>

        <Text style={[s.h2, s.section]}>Messages</Text>
        {!FridayNotifications ? (
          <Text style={s.muted}>Reading WhatsApp/SMS needs the FRIDAY development build (not available in Expo Go).</Text>
        ) : (
          <>
            <View style={s.row}>
              <Text style={notifAccess ? s.ok : s.dangerText}>
                Notification access: {notifAccess ? 'on ✓' : 'off'}
              </Text>
              <Pressable onPress={() => FridayNotifications?.openPermissionSettings()} accessibilityRole="button">
                <Text style={s.current}>{notifAccess ? 'Manage' : 'Turn on'}</Text>
              </Pressable>
            </View>
            <Text style={s.muted}>FRIDAY only reads new notifications from the apps you switch on below. Messages are stored on this phone.</Text>
            {SUPPORTED_APPS.map((a) => (
              <View key={a.pkg} style={s.row}>
                <Text style={s.text}>{a.name}</Text>
                <Switch value={allowedApps.includes(a.pkg)} onValueChange={(on) => toggleApp(a.pkg, on)} />
              </View>
            ))}
            <View style={s.row}>
              <Text style={s.text}>Announce new messages aloud (sender name only)</Text>
              <Switch value={announce} onValueChange={toggleAnnounce} />
            </View>
            <Text style={s.muted}>
              Replies are sent only when you tap Send in the Inbox. Automated replies can break WhatsApp’s terms, so FRIDAY never sends on her own.
            </Text>
          </>
        )}

        <Text style={[s.h2, s.section]}>Privacy</Text>
        <Text style={s.muted}>
          Chats and memories are stored on this phone. Each message (with your profile and memories) is sent to Google Gemini. On the free
          tier Google may use this data to improve its models, so don’t share passwords or very private information.
        </Text>
        <View style={s.bottomSpace} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = (t: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.bg },
    content: { padding: 16, gap: 8 },
    h1: { color: t.text, fontSize: 26, fontWeight: '800' },
    h2: { color: t.text, fontSize: 18, fontWeight: '700', marginTop: 8 },
    section: { marginTop: 24 },
    text: { color: t.text, flex: 1 },
    muted: { color: t.muted, lineHeight: 20 },
    current: { color: t.accent, fontWeight: '600' },
    ok: { color: '#3fb950', fontWeight: '600' },
    danger: { color: t.danger, fontWeight: '600' },
    dangerText: { color: t.danger },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
    spacer: { marginTop: 8 },
    input: {
      backgroundColor: t.surface,
      color: t.text,
      borderRadius: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      padding: 12,
      fontSize: 16,
    },
    button: { backgroundColor: t.accent, borderRadius: 10, padding: 14, alignItems: 'center' },
    disabled: { opacity: 0.4 },
    buttonText: { color: '#00131f', fontWeight: '700', fontSize: 16 },
    secondary: { borderWidth: 1, borderColor: t.accent, borderRadius: 10, padding: 12, alignItems: 'center' },
    secondaryText: { color: t.accent, fontWeight: '600' },
    model: { backgroundColor: t.surface, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: t.border },
    modelActive: { borderColor: t.accent, backgroundColor: t.surfaceAlt },
    modelName: { color: t.text, fontWeight: '600' },
    modelId: { color: t.muted, fontSize: 12 },
    bottomSpace: { height: 40 },
  });
