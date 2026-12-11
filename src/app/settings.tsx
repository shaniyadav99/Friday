// API key, model choice, voice announcements, background mode, and app exclusions.

import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { router, useFocusEffect } from 'expo-router';
import { listModels, type ModelInfo } from '../ai/gemini';
import { listGroqModels } from '../ai/groq';
import FridayNotifications, {
  type HealthConnectStatus,
  type InstalledApp,
  type PermissionStatuses,
  type VoiceProfileInfo,
} from '../../modules/friday-notifications';
import { getState as getBrainState, migrateLocalMemoriesToBrain } from '../lib/brain';
import { syncBrainNow } from '../lib/brainSync';
import { SUPPORTED_APPS } from '../lib/messages';
import { getPermissionStatuses, requestPhonePermissions } from '../lib/phone';
import {
  DEFAULT_GROQ_MODEL,
  DEFAULT_MODEL,
  deleteApiKey,
  deleteBrainConfig,
  deleteGroqApiKey,
  getApiKey,
  getBrainConfig,
  getGroqApiKey,
  loadSettings,
  saveApiKey,
  saveBackgroundEnabled,
  saveBrainConfig,
  saveGroqApiKey,
  saveGroqModel,
  saveModel,
  saveOnboardingDone,
  saveSpeakReplies,
  saveLanguage,
  saveShareMessageText,
} from '../lib/settings';
import { useApp } from '../lib/AppContext';
import { DiagnosticsSheet } from '../components/Diagnostics';
import { useTheme, type Theme } from '../lib/theme';

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const { reload, settings: appSettings } = useApp();
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const [brainUrlInput, setBrainUrlInput] = useState('https://friday-brain.yshani477.workers.dev');
  const [brainTokenInput, setBrainTokenInput] = useState('');
  const [hasBrain, setHasBrain] = useState(false);
  const [brainFromBuild, setBrainFromBuild] = useState(false);
  const [savedBrainUrl, setSavedBrainUrl] = useState('');
  const [brainStatus, setBrainStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [brainLoading, setBrainLoading] = useState(false);

  const [keyInput, setKeyInput] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  const [groqInput, setGroqInput] = useState('');
  const [hasGroqKey, setHasGroqKey] = useState(false);
  const [groqModel, setGroqModel] = useState(DEFAULT_GROQ_MODEL);
  const [groqModels, setGroqModels] = useState<ModelInfo[]>([]);
  const [groqStatus, setGroqStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [groqLoading, setGroqLoading] = useState(false);

  const [speakReplies, setSpeakReplies] = useState(true);
  const [language, setLanguage] = useState<'hi' | 'en' | 'hinglish'>('hi');
  const [shareText, setShareText] = useState(true);
  const [bgEnabled, setBgEnabled] = useState(true);

  const [perms, setPerms] = useState<PermissionStatuses>(() => getPermissionStatuses());
  const [allowedApps, setAllowedApps] = useState<string[]>([]);
  const [announce, setAnnounce] = useState(true);
  const [announceMode, setAnnounceMode] = useState<'full' | 'sender'>('full');
  const [announceCalls, setAnnounceCalls] = useState(true);
  const [announceEvents, setAnnounceEvents] = useState(true);
  const [readPhoneEvents, setReadPhoneEvents] = useState(true);
  const [excludePayments, setExcludePayments] = useState(true);
  const [wakeEnabled, setWakeEnabled] = useState(false);
  const [ignoringBattery, setIgnoringBattery] = useState(false);
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfileInfo | null>(null);
  const [hcStatus, setHcStatus] = useState<HealthConnectStatus | null>(null);
  const [syncStatus, setSyncStatus] = useState<string | null>(null);

  const [installedApps, setInstalledApps] = useState<InstalledApp[]>([]);
  const [excludedApps, setExcludedApps] = useState<string[]>([]);
  const [showApps, setShowApps] = useState(false);

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const [settings, key, gKey, brainCfg] = await Promise.all([
          loadSettings(db),
          getApiKey(),
          getGroqApiKey(),
          getBrainConfig(),
        ]);
        setModel(settings.model);
        setGroqModel(settings.groqModel);
        setSpeakReplies(settings.speakReplies);
        setLanguage(settings.language);
        setShareText(settings.shareMessageText);
        setBgEnabled(settings.backgroundEnabled);
        setHasKey(Boolean(key));
        setHasGroqKey(Boolean(gKey));
        setHasBrain(brainCfg.configured);
        setBrainFromBuild(Boolean(brainCfg.fromBuild));
        setSavedBrainUrl(brainCfg.url ?? '');
        if (brainCfg.url) setBrainUrlInput(brainCfg.url);
        setPerms(getPermissionStatuses());
        if (FridayNotifications) {
          setAllowedApps(FridayNotifications.getAllowedApps());
          setAnnounce(FridayNotifications.getAnnounce());
          setAnnounceMode(FridayNotifications.getAnnounceMode());
          setAnnounceCalls(FridayNotifications.getAnnounceCalls());
          setAnnounceEvents(FridayNotifications.getAnnounceEvents());
          setReadPhoneEvents(FridayNotifications.getReadPhoneEvents());
          setExcludePayments(FridayNotifications.getExcludePayments());
          setExcludedApps(FridayNotifications.getExcludedApps());
          setWakeEnabled(FridayNotifications.getWakeEnabled());
          setIgnoringBattery(FridayNotifications.isIgnoringBatteryOptimizations());
          setVoiceProfile(FridayNotifications.getVoiceProfile());
          FridayNotifications.getHealthConnectStatus().then(setHcStatus).catch(() => {});
        }
      })();
    }, [db]),
  );

  const grantRuntimePerms = async () => {
    const next = await requestPhonePermissions();
    setPerms(next);
  };

  const toggleBackground = async (on: boolean) => {
    setBgEnabled(on);
    await saveBackgroundEnabled(db, on);
    if (FridayNotifications) {
      if (on) FridayNotifications.startBackgroundService();
      else FridayNotifications.stopBackgroundService();
    }
    await reload();
  };

  const toggleWake = async (on: boolean) => {
    if (on && !perms.recordAudio) {
      const next = await requestPhonePermissions();
      setPerms(next);
      if (!next.recordAudio) return;
    }
    setWakeEnabled(on);
    FridayNotifications?.setWakeEnabled(on);
    if (on && bgEnabled) FridayNotifications?.startBackgroundService();
  };

  const toggleApp = (pkg: string, on: boolean) => {
    const next = on ? [...new Set([...allowedApps, pkg])] : allowedApps.filter((p) => p !== pkg);
    setAllowedApps(next);
    FridayNotifications?.setAllowedApps(next);
  };

  const toggleExcludedApp = (pkg: string, exclude: boolean) => {
    const next = exclude ? [...new Set([...excludedApps, pkg])] : excludedApps.filter((p) => p !== pkg);
    setExcludedApps(next);
    FridayNotifications?.setExcludedApps(next);
    setInstalledApps((prev) => prev.map((a) => (a.pkg === pkg ? { ...a, excluded: exclude } : a)));
  };

  const loadInstalledApps = async () => {
    if (!FridayNotifications) return;
    if (showApps) {
      setShowApps(false);
      return;
    }
    const apps = await FridayNotifications.getInstalledApps();
    setInstalledApps(apps);
    setShowApps(true);
  };

  const rerunOnboarding = async () => {
    await saveOnboardingDone(db, false);
    await reload();
    router.replace('/');
  };

  const testBrain = async (override?: { url: string; token: string }) => {
    setBrainLoading(true);
    setBrainStatus(null);
    try {
      const state = await getBrainState(override);
      setBrainStatus({
        ok: true,
        text: `Connected ✓ ${state.facts.length} facts · ${state.goals.length} goals · ${state.upcoming.length} upcoming check-ins`,
      });
      return true;
    } catch (e) {
      setBrainStatus({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBrainLoading(false);
    }
  };

  const saveBrain = async () => {
    const url = brainUrlInput.trim();
    const token = brainTokenInput.trim();
    if (!url || !token) return;
    if (await testBrain({ url, token })) {
      await saveBrainConfig(url, token);
      setHasBrain(true);
      setSavedBrainUrl(url.replace(/\/+$/, ''));
      setBrainTokenInput('');
      try {
        const mig = await migrateLocalMemoriesToBrain(db);
        if (!mig.alreadyDone && mig.stored > 0) {
          setBrainStatus({ ok: true, text: `Connected ✓ Migrated ${mig.stored} local facts & people to Brain.` });
        }
      } catch {
      }
      await reload();
    }
  };

  const syncLocalToBrain = async () => {
    setBrainLoading(true);
    try {
      const res = await migrateLocalMemoriesToBrain(db, { force: true });
      setBrainStatus({ ok: true, text: `Synced ${res.stored} memories & people to Brain ✓` });
    } catch (e) {
      setBrainStatus({ ok: false, text: (e as Error).message });
    } finally {
      setBrainLoading(false);
    }
  };

  const removeBrain = () => {
    Alert.alert('Disconnect FRIDAY Brain?', 'Chat will fall back to local Groq / Gemini on the phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: async () => {
          await deleteBrainConfig();
          setHasBrain(false);
          setSavedBrainUrl('');
          setBrainStatus(null);
          await reload();
        },
      },
    ]);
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

  const testAndLoadGroq = async (key: string) => {
    setGroqLoading(true);
    setGroqStatus(null);
    try {
      const list = await listGroqModels(key);
      setGroqModels(list);
      const preferredOrder = [
        groqModel,
        'llama-3.1-8b-instant',
        'meta-llama/llama-4-scout-17b-16e-instruct',
        'openai/gpt-oss-20b',
        'llama-3.3-70b-versatile',
        'qwen/qwen3-32b',
        'openai/gpt-oss-120b',
      ];
      const best = preferredOrder.find((id) => list.some((m) => m.id === id)) ?? list[0]?.id;
      if (best && best !== groqModel) {
        setGroqModel(best);
        await saveGroqModel(db, best);
      }
      setGroqStatus({ ok: true, text: `Groq works ✓ Whisper + ${list.length} chat models ready.` });
      return true;
    } catch (e) {
      setGroqStatus({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setGroqLoading(false);
    }
  };

  const saveGroqKey = async () => {
    const key = groqInput.trim();
    if (!key) return;
    if (await testAndLoadGroq(key)) {
      await saveGroqApiKey(key);
      setGroqInput('');
      setHasGroqKey(true);
      await reload();
    }
  };

  const removeGroqKey = () => {
    Alert.alert('Remove Groq API key?', 'FRIDAY will use Gemini alone if a Gemini key is saved.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await deleteGroqApiKey();
          setHasGroqKey(false);
          setGroqModels([]);
          setGroqStatus(null);
          await reload();
        },
      },
    ]);
  };

  const loadGroqModels = async () => {
    const key = await getGroqApiKey();
    if (key) await testAndLoadGroq(key);
  };

  const chooseGroqModel = async (id: string) => {
    setGroqModel(id);
    await saveGroqModel(db, id);
    await reload();
  };

  const chooseLanguage = async (lang: 'hi' | 'en' | 'hinglish') => {
    setLanguage(lang);
    await saveLanguage(db, lang);
    await reload();
  };

  const toggleShareText = async (on: boolean) => {
    setShareText(on);
    await saveShareMessageText(db, on);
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

        <Pressable style={s.secondary} onPress={() => setShowDiagnostics(true)} accessibilityRole="button">
          <Text style={s.secondaryText}>🩺 Diagnostics — why isn't FRIDAY working?</Text>
        </Pressable>
        <DiagnosticsSheet t={t} visible={showDiagnostics} onClose={() => setShowDiagnostics(false)} db={db} settings={appSettings} />

        <Text style={s.h2}>FRIDAY Brain (Cloudflare Always-On Mind)</Text>
        <Text style={s.muted}>
          Connects FRIDAY to your Cloudflare Durable Object brain for long-term memory, routine learning, coaches, research, and wearable health checks.
        </Text>
        {hasBrain ? (
          <>
            <View style={s.row}>
              <Text style={s.ok}>
                Connected: {savedBrainUrl} {brainFromBuild ? '(Pre-configured ✓)' : ''}
              </Text>
              {!brainFromBuild && (
                <Pressable onPress={removeBrain} accessibilityRole="button">
                  <Text style={s.danger}>Reset</Text>
                </Pressable>
              )}
            </View>
            <Pressable style={s.secondary} onPress={() => testBrain()} disabled={brainLoading}>
              <Text style={s.secondaryText}>Test connection (GET /state)</Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={syncLocalToBrain} disabled={brainLoading}>
              <Text style={s.secondaryText}>Migrate local memories & people to Brain</Text>
            </Pressable>
          </>
        ) : (
          <>
            <TextInput
              style={s.input}
              value={brainUrlInput}
              onChangeText={setBrainUrlInput}
              placeholder="Brain Worker URL (https://friday-brain....workers.dev)"
              placeholderTextColor={t.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            <TextInput
              style={s.input}
              value={brainTokenInput}
              onChangeText={setBrainTokenInput}
              placeholder="FRIDAY_TOKEN"
              placeholderTextColor={t.muted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Pressable
              style={[s.button, (!brainUrlInput.trim() || !brainTokenInput.trim()) && s.disabled]}
              onPress={saveBrain}
              disabled={!brainUrlInput.trim() || !brainTokenInput.trim() || brainLoading}
            >
              <Text style={s.buttonText}>Test & connect Brain</Text>
            </Pressable>
          </>
        )}
        {brainLoading && <ActivityIndicator color={t.accent} style={s.spacer} />}
        {brainStatus && <Text style={brainStatus.ok ? s.ok : s.dangerText}>{brainStatus.text}</Text>}

        <Text style={[s.h2, s.section]}>Groq API key (Voice Whisper + Offline Fallback)</Text>
        <Text style={s.muted}>
          Free at console.groq.com → API Keys. Gives Whisper voice recognition (2,000/day free) + instant replies, with Gemini as automatic fallback.
        </Text>
        {hasGroqKey ? (
          <View style={s.row}>
            <Text style={s.ok}>Groq key saved ✓ (Active Primary)</Text>
            <Pressable onPress={removeGroqKey} accessibilityRole="button">
              <Text style={s.danger}>Remove</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <TextInput
              style={s.input}
              value={groqInput}
              onChangeText={setGroqInput}
              placeholder="Paste your Groq API key (gsk_...)"
              placeholderTextColor={t.muted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Pressable
              style={[s.button, !groqInput.trim() && s.disabled]}
              onPress={saveGroqKey}
              disabled={!groqInput.trim() || groqLoading}
            >
              <Text style={s.buttonText}>Test & save Groq key</Text>
            </Pressable>
          </>
        )}
        {groqLoading && <ActivityIndicator color={t.accent} style={s.spacer} />}
        {groqStatus && <Text style={groqStatus.ok ? s.ok : s.dangerText}>{groqStatus.text}</Text>}

        {hasGroqKey && (
          <>
            <Text style={[s.h2, s.section]}>Groq Chat Model</Text>
            <Text style={s.current}>Current: {groqModel}</Text>
            <Pressable style={s.secondary} onPress={loadGroqModels} accessibilityRole="button">
              <Text style={s.secondaryText}>{groqModels.length ? 'Refresh Groq models' : 'Show available Groq models'}</Text>
            </Pressable>
            {groqModels.map((m) => (
              <Pressable
                key={m.id}
                onPress={() => chooseGroqModel(m.id)}
                style={[s.model, m.id === groqModel && s.modelActive]}
                accessibilityRole="radio"
                accessibilityState={{ selected: m.id === groqModel }}
              >
                <Text style={s.modelName}>{m.displayName}</Text>
                <Text style={s.modelId}>{m.id}</Text>
              </Pressable>
            ))}
          </>
        )}

        <Text style={[s.h2, s.section]}>Gemini API key (Backup / Multimodal)</Text>
        <Text style={s.muted}>
          Create a free key at aistudio.google.com → Get API key. Stored encrypted on this phone only.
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

        <Text style={[s.h2, s.section]}>Background & Lock-Screen Mode</Text>
        {!FridayNotifications ? (
          <Text style={s.muted}>Background assistant mode requires the FRIDAY Android build.</Text>
        ) : (
          <>
            <View style={s.row}>
              <Text style={s.text}>Keep FRIDAY active when phone is locked</Text>
              <Switch value={bgEnabled} onValueChange={toggleBackground} />
            </View>
            <View style={s.row}>
              <Text style={s.text}>Hands-free “Hey FRIDAY” voice listener</Text>
              <Switch value={wakeEnabled} onValueChange={toggleWake} />
            </View>
            <Text style={s.muted}>
              Voice profile: {voiceProfile?.enrolled ? `Learned ✓ (${Math.round(voiceProfile.pitchHz)} Hz)` : 'Not recorded yet'}
            </Text>
            <Pressable
              style={s.secondary}
              onPress={() => {
                FridayNotifications?.openBatteryOptimizationSettings();
                setTimeout(() => setIgnoringBattery(FridayNotifications?.isIgnoringBatteryOptimizations() ?? false), 1500);
              }}
            >
              <Text style={s.secondaryText}>
                {ignoringBattery ? 'Battery optimization disabled ✓' : 'Allow unrestricted background battery'}
              </Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={rerunOnboarding}>
              <Text style={s.secondaryText}>Re-record Voice & Run Boss Setup</Text>
            </Pressable>
          </>
        )}

        <Text style={[s.h2, s.section]}>Phone & Intern Permissions</Text>
        {FridayNotifications && (
          <>
            <View style={s.row}>
              <Text style={perms.notificationAccess ? s.ok : s.dangerText}>
                Notification access: {perms.notificationAccess ? 'on ✓' : 'off'}
              </Text>
              <Pressable onPress={() => FridayNotifications?.openPermissionSettings()} accessibilityRole="button">
                <Text style={s.current}>{perms.notificationAccess ? 'Manage' : 'Turn on'}</Text>
              </Pressable>
            </View>
            <Text style={s.muted}>
              Calls: {perms.phoneState && perms.callLog ? 'on ✓' : 'off'} · Direct Dial: {perms.callPhone ? 'on ✓' : 'off'} · Contacts:{' '}
              {perms.contacts ? 'on ✓' : 'off'} · Mic: {perms.recordAudio ? 'on ✓' : 'off'} · Reminders:{' '}
              {perms.postNotifications ? 'on ✓' : 'off'}
            </Text>
            <Pressable style={s.secondary} onPress={grantRuntimePerms} accessibilityRole="button">
              <Text style={s.secondaryText}>Grant Call, Contact, Direct Dial, Mic & Reminder Permissions</Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={() => FridayNotifications?.openOverlaySettings()} accessibilityRole="button">
              <Text style={s.secondaryText}>
                {perms.overlay ? 'Dynamic Island Overlay: enabled ✓' : 'Enable Dynamic Island (“Display over other apps”)'}
              </Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={() => FridayNotifications?.openAccessibilitySettings()} accessibilityRole="button">
              <Text style={s.secondaryText}>
                {perms.accessibility
                  ? 'Cross-App Screen Control (Accessibility): enabled ✓'
                  : 'Enable Cross-App Screen Control (Accessibility)'}
              </Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={() => FridayNotifications?.openUsageAccessSettings()} accessibilityRole="button">
              <Text style={s.secondaryText}>
                {perms.usageStats
                  ? 'Usage Access (Routine Learning): enabled ✓'
                  : 'Enable Usage Access (for app-open routine learning)'}
              </Text>
            </Pressable>

            <Text style={[s.h2, s.section]}>Wristband & Health Connect</Text>
            <Text style={s.muted}>
              {hcStatus?.sdkStatus === 'available'
                ? `Metrics granted: ${hcStatus.grantedCount}/${hcStatus.totalCount} · Background read: ${hcStatus.backgroundGranted ? 'on ✓' : 'off'}`
                : hcStatus?.sdkStatus === 'update_required'
                  ? 'Health Connect app needs an update from Play Store.'
                  : 'Health Connect status: checking or unavailable on this Android build.'}
            </Text>
            <Text style={s.muted}>
              In your band app (Mi Fitness / Zepp / Fitbit / Samsung Health / Noise / boAt), turn on Sync to Health Connect.
            </Text>
            <Pressable
              style={s.secondary}
              onPress={async () => {
                if (!FridayNotifications) return;
                const next = await FridayNotifications.requestHealthConnectPermissions();
                setHcStatus(next);
              }}
              accessibilityRole="button"
            >
              <Text style={s.secondaryText}>
                {hcStatus?.allGranted ? 'Health Connect permissions granted ✓' : 'Grant Health Connect & Background Permissions'}
              </Text>
            </Pressable>
            <Pressable style={s.secondary} onPress={() => FridayNotifications?.openHealthConnectSettings()} accessibilityRole="button">
              <Text style={s.secondaryText}>Open Health Connect Settings</Text>
            </Pressable>
            <Pressable
              style={s.secondary}
              onPress={async () => {
                setSyncStatus('Syncing…');
                try {
                  const res = await syncBrainNow(db, await loadSettings(db), { speakOutbox: false });
                  setSyncStatus(`Synced ${res.eventsSent} events, ${res.healthSent} health samples, ${res.outboxItems.length} outbox items ✓`);
                } catch (e) {
                  setSyncStatus((e as Error).message);
                }
              }}
              accessibilityRole="button"
            >
              <Text style={s.secondaryText}>Sync Events, Health & Outbox Now</Text>
            </Pressable>
            {syncStatus && <Text style={s.ok}>{syncStatus}</Text>}
          </>
        )}

        <Text style={[s.h2, s.section]}>Language & privacy</Text>
        <View style={[s.row, { flexWrap: 'wrap' }]}>
          <Text style={s.text}>Quick phrases in</Text>
          <View style={{ flexDirection: 'row' }}>
            {(['hi', 'hinglish', 'en'] as const).map((l) => (
              <Pressable
                key={l}
                onPress={() => chooseLanguage(l)}
                accessibilityRole="radio"
                accessibilityState={{ selected: language === l }}
                style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, marginLeft: 6, backgroundColor: language === l ? t.accent : t.surfaceAlt }}
              >
                <Text style={{ color: language === l ? '#fff' : t.text }}>{l === 'hi' ? 'हिंदी' : l === 'hinglish' ? 'Hinglish' : 'English'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={s.row}>
          <Text style={[s.text, { flex: 1 }]}>Send message text to AI & brain (off = only who/which app/when)</Text>
          <Switch value={shareText} onValueChange={toggleShareText} />
        </View>
        <Text style={s.muted}>
          With it off, FRIDAY still learns who matters and when, but never sends what people wrote to any AI. Drafting a reply you ask for still reads that chat.
        </Text>

        <Text style={[s.h2, s.section]}>Voice & Live Announcements</Text>
        <View style={s.row}>
          <Text style={s.text}>Read FRIDAY’s replies aloud</Text>
          <Switch value={speakReplies} onValueChange={toggleSpeak} />
        </View>
        {FridayNotifications && (
          <>
            <View style={s.row}>
              <Text style={s.text}>Announce incoming & missed calls aloud</Text>
              <Switch
                value={announceCalls}
                onValueChange={(on) => {
                  setAnnounceCalls(on);
                  FridayNotifications?.setAnnounceCalls(on);
                }}
              />
            </View>
            <View style={s.row}>
              <Text style={s.text}>Announce new messages aloud</Text>
              <Switch
                value={announce}
                onValueChange={(on) => {
                  setAnnounce(on);
                  FridayNotifications?.setAnnounce(on);
                }}
              />
            </View>
            <View style={s.row}>
              <Text style={s.text}>Speak message preview (off = sender name only)</Text>
              <Switch
                value={announceMode === 'full'}
                onValueChange={(full) => {
                  const m = full ? 'full' : 'sender';
                  setAnnounceMode(m);
                  FridayNotifications?.setAnnounceMode(m);
                }}
              />
            </View>
            <View style={s.row}>
              <Text style={s.text}>Read all non-payment app notifications</Text>
              <Switch
                value={readPhoneEvents}
                onValueChange={(on) => {
                  setReadPhoneEvents(on);
                  FridayNotifications?.setReadPhoneEvents(on);
                }}
              />
            </View>
            <View style={s.row}>
              <Text style={s.text}>Announce important app notifications aloud</Text>
              <Switch
                value={announceEvents}
                onValueChange={(on) => {
                  setAnnounceEvents(on);
                  FridayNotifications?.setAnnounceEvents(on);
                }}
              />
            </View>
          </>
        )}

        <Text style={[s.h2, s.section]}>App Access & Payment Exclusion</Text>
        {FridayNotifications && (
          <>
            <View style={s.row}>
              <Text style={s.text}>Strictly exclude payment, UPI & banking apps</Text>
              <Switch
                value={excludePayments}
                onValueChange={(on) => {
                  setExcludePayments(on);
                  FridayNotifications?.setExcludePayments(on);
                }}
              />
            </View>
            <Text style={s.muted}>Chat apps with quick-reply support:</Text>
            {SUPPORTED_APPS.map((a) => (
              <View key={a.pkg} style={s.row}>
                <Text style={s.text}>{a.name}</Text>
                <Switch value={allowedApps.includes(a.pkg)} onValueChange={(on) => toggleApp(a.pkg, on)} />
              </View>
            ))}
            <Pressable style={s.secondary} onPress={loadInstalledApps}>
              <Text style={s.secondaryText}>{showApps ? 'Hide Installed Apps List' : 'Choose Excluded Installed Apps'}</Text>
            </Pressable>
            {showApps &&
              installedApps.map((app) => (
                <View key={app.pkg} style={s.row}>
                  <Text style={s.text}>
                    {app.name}
                    {app.isPayment ? ' (Payment protected)' : ''}
                  </Text>
                  <Switch
                    value={!app.excluded}
                    disabled={app.isPayment && excludePayments}
                    onValueChange={(allow) => toggleExcludedApp(app.pkg, !allow)}
                  />
                </View>
              ))}
          </>
        )}

        <Text style={[s.h2, s.section]}>Privacy</Text>
        <Text style={s.muted}>
          Payment, UPI, banking, and authenticator apps are blocked before reading. Other app context, calls, and memories stay on your phone;
          active voice/prompts go only to your configured AI provider (Groq / Google Gemini).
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
