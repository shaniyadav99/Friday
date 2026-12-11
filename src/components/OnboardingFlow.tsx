// First-time Boss Setup & Voice Enrollment flow.

import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import FridayNotifications, {
  type HealthConnectStatus,
  type PermissionStatuses,
} from '../../modules/friday-notifications';
import { upsertPerson } from '../lib/db';
import { getPermissionStatuses, requestPhonePermissions, syncPeopleHintsToNative } from '../lib/phone';
import {
  saveBackgroundEnabled,
  saveOnboardingDone,
  saveProfile,
  type AppSettings,
} from '../lib/settings';
import { speak, stopSpeaking } from '../lib/speech';
import { useTheme, type Theme } from '../lib/theme';

export function OnboardingFlow({
  settings,
  onDone,
}: {
  settings: AppSettings;
  onDone: () => Promise<void>;
}) {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [userName, setUserName] = useState(settings.profile.userName || 'Boss');
  const [aboutMe, setAboutMe] = useState(settings.profile.aboutMe);
  const [replyStyle, setReplyStyle] = useState(settings.profile.replyStyle);
  const [vipName, setVipName] = useState('');
  const [vipRel, setVipRel] = useState('');

  const [recording, setRecording] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<{ ok: boolean; text: string } | null>(() => {
    const vp = FridayNotifications?.getVoiceProfile();
    return vp?.enrolled ? { ok: true, text: `Voice saved ✓ (${Math.round(vp.pitchHz)} Hz)` } : null;
  });

  const [perms, setPerms] = useState<PermissionStatuses>(() => getPermissionStatuses());
  const [bgEnabled, setBgEnabled] = useState(true);
  const [wakeEnabled, setWakeEnabled] = useState(true);
  const [ignoringBattery, setIgnoringBattery] = useState(
    () => FridayNotifications?.isIgnoringBatteryOptimizations() ?? false,
  );
  const [hcStatus, setHcStatus] = useState<HealthConnectStatus | null>(null);

  useEffect(() => {
    speak("Hello Boss. I'm FRIDAY, your personal assistant. Tell me a bit about you and record a quick voice sample so I know you.");
    return () => {
      void stopSpeaking();
    };
  }, []);

  const saveStep1 = async () => {
    const cleanName = userName.trim() || 'Boss';
    await saveProfile(db, {
      userName: cleanName,
      aboutMe: aboutMe.trim(),
      replyStyle: replyStyle.trim(),
    });
    FridayNotifications?.setBossName(cleanName);
    if (vipName.trim()) {
      await upsertPerson(db, {
        name: vipName.trim(),
        relationship: vipRel.trim() || 'VIP',
        priority: 'vip',
      });
      await syncPeopleHintsToNative(db);
    }
    setStep(2);
    speak(`Got it, ${cleanName}. Now tap record and say: Hey FRIDAY, check my WhatsApp messages.`);
  };

  const recordVoice = async () => {
    if (!FridayNotifications) return;
    stopSpeaking();
    let status = getPermissionStatuses();
    if (!status.recordAudio) {
      status = await requestPhonePermissions();
      setPerms(status);
    }
    if (!status.recordAudio) {
      setVoiceStatus({ ok: false, text: 'Microphone permission is needed to learn your voice.' });
      return;
    }
    setRecording(true);
    setVoiceStatus(null);
    const res = await FridayNotifications.enrollVoiceSample(3500);
    setRecording(false);
    if (res.ok) {
      setVoiceStatus({ ok: true, text: `Voice profile learned ✓ (${Math.round(res.pitchHz)} Hz)` });
      speak(`Voice saved, ${userName.trim() || 'Boss'}. I'll recognize you when you call me.`);
    } else {
      setVoiceStatus({ ok: false, text: res.message });
    }
  };

  const grantAllRuntime = async () => {
    const next = await requestPhonePermissions();
    setPerms(next);
    setIgnoringBattery(FridayNotifications?.isIgnoringBatteryOptimizations() ?? false);
  };

  const finish = async () => {
    await saveBackgroundEnabled(db, bgEnabled);
    await saveOnboardingDone(db, true);
    if (FridayNotifications) {
      FridayNotifications.setExcludePayments(true);
      FridayNotifications.setReadPhoneEvents(true);
      FridayNotifications.setAnnounce(true);
      FridayNotifications.setAnnounceCalls(true);
      FridayNotifications.setWakeEnabled(wakeEnabled && perms.recordAudio);
      if (bgEnabled) FridayNotifications.startBackgroundService();
    }
    await onDone();
  };

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <Text style={s.brand}>FRIDAY</Text>
        <Text style={s.step}>Step {step} of 4</Text>

        {step === 1 && (
          <>
            <Text style={s.h1}>Let’s get to know you</Text>
            <Text style={s.muted}>
              Treat me like your new intern. Everything stays on your phone and shapes how I talk, brief you, and handle your calls and messages.
            </Text>

            <Text style={s.label}>What should I call you?</Text>
            <TextInput style={s.input} value={userName} onChangeText={setUserName} placeholder="Boss or your name" placeholderTextColor={t.muted} />

            <Text style={s.label}>About you & your routine</Text>
            <TextInput
              style={[s.input, s.multi]}
              value={aboutMe}
              onChangeText={setAboutMe}
              placeholder="City, daily schedule, interests, what matters most…"
              placeholderTextColor={t.muted}
              multiline
            />

            <Text style={s.label}>How should I draft replies for you?</Text>
            <TextInput
              style={[s.input, s.multi]}
              value={replyStyle}
              onChangeText={setReplyStyle}
              placeholder="e.g. Short Hinglish with friends, polite English with others"
              placeholderTextColor={t.muted}
              multiline
            />

            <Text style={s.label}>One important person to watch out for (optional)</Text>
            <View style={s.pairRow}>
              <TextInput style={[s.input, s.flex]} value={vipName} onChangeText={setVipName} placeholder="Name (e.g. Mom)" placeholderTextColor={t.muted} />
              <TextInput style={[s.input, s.flex]} value={vipRel} onChangeText={setVipRel} placeholder="Relation (e.g. Mother)" placeholderTextColor={t.muted} />
            </View>

            <Pressable style={s.primary} onPress={saveStep1}>
              <Text style={s.primaryText}>Next: Learn my voice →</Text>
            </Pressable>
          </>
        )}

        {step === 2 && (
          <>
            <Text style={s.h1}>Train your voice</Text>
            <Text style={s.muted}>
              Record a 3.5-second voice sample so FRIDAY learns your voice pitch and signature. Say out loud:
            </Text>
            <View style={s.quoteBox}>
              <Text style={s.quote}>“Hey FRIDAY, check my WhatsApp messages”</Text>
            </View>

            <Pressable style={[s.primary, recording && s.recordingBtn]} onPress={recordVoice} disabled={recording}>
              {recording ? (
                <View style={s.rowCenter}>
                  <ActivityIndicator color="#00131f" />
                  <Text style={s.primaryText}>Listening for 3.5s…</Text>
                </View>
              ) : (
                <Text style={s.primaryText}>{voiceStatus?.ok ? 'Re-record voice sample' : '🎙 Record my voice'}</Text>
              )}
            </Pressable>

            {voiceStatus && (
              <Text style={voiceStatus.ok ? s.ok : s.danger}>{voiceStatus.text}</Text>
            )}

            <View style={s.pairRow}>
              <Pressable style={[s.secondary, s.flex]} onPress={() => setStep(1)}>
                <Text style={s.secondaryText}>← Back</Text>
              </Pressable>
              <Pressable
                style={[s.primary, s.flex]}
                onPress={() => {
                  setPerms(getPermissionStatuses());
                  setStep(3);
                }}
              >
                <Text style={s.primaryText}>{voiceStatus?.ok ? 'Next: Phone access →' : 'Skip for now →'}</Text>
              </Pressable>
            </View>
          </>
        )}

        {step === 3 && (
          <>
            <Text style={s.h1}>Full Phone & Background Access</Text>
            <Text style={s.muted}>
              FRIDAY reads calls, contacts, and notifications across your apps (excluding payment & banking apps) and stays active even when the phone is locked.
            </Text>

            <Pressable style={s.secondary} onPress={grantAllRuntime}>
              <Text style={s.secondaryText}>
                {perms.phoneState && perms.callLog && perms.contacts && perms.recordAudio
                  ? 'Phone, Calls, Contacts & Mic granted ✓'
                  : '1. Grant Phone, Calls, Contacts & Mic'}
              </Text>
            </Pressable>

            <Pressable style={s.secondary} onPress={() => FridayNotifications?.openPermissionSettings()}>
              <Text style={s.secondaryText}>
                {perms.notificationAccess
                  ? 'Notification Access granted ✓'
                  : '2. Enable Notification Access (All apps except payments)'}
              </Text>
            </Pressable>

            <Pressable
              style={s.secondary}
              onPress={() => FridayNotifications?.openOverlaySettings()}
            >
              <Text style={s.secondaryText}>
                {perms.overlay
                  ? '3. Dynamic Island Overlay granted ✓'
                  : '3. Enable Dynamic Island (“Display over other apps”)'}
              </Text>
            </Pressable>

            <Pressable
              style={s.secondary}
              onPress={() => {
                FridayNotifications?.openBatteryOptimizationSettings();
                setTimeout(() => setIgnoringBattery(FridayNotifications?.isIgnoringBatteryOptimizations() ?? false), 1500);
              }}
            >
              <Text style={s.secondaryText}>
                {ignoringBattery ? '4. Battery optimization disabled ✓' : '4. Allow background run while locked (Battery)'}
              </Text>
            </Pressable>

            <View style={s.switchRow}>
              <Text style={s.labelInline}>Run continuously in background (when locked)</Text>
              <Switch value={bgEnabled} onValueChange={setBgEnabled} />
            </View>

            <View style={s.switchRow}>
              <Text style={s.labelInline}>Hands-free “Hey FRIDAY” voice commands</Text>
              <Switch value={wakeEnabled} onValueChange={setWakeEnabled} />
            </View>

            <View style={s.pairRow}>
              <Pressable style={[s.secondary, s.flex]} onPress={() => setStep(2)}>
                <Text style={s.secondaryText}>← Back</Text>
              </Pressable>
              <Pressable
                style={[s.primary, s.flex]}
                onPress={() => {
                  FridayNotifications?.getHealthConnectStatus().then(setHcStatus).catch(() => {});
                  setStep(4);
                }}
              >
                <Text style={s.primaryText}>Next: Wristband →</Text>
              </Pressable>
            </View>
          </>
        )}

        {step === 4 && (
          <>
            <Text style={s.h1}>Wristband & Routine Learning</Text>
            <Text style={s.muted}>
              Connect your fitness band so FRIDAY learns your real sleep schedule and watches heart rate, SpO2, HRV, and steps:
            </Text>
            <View style={s.quoteBox}>
              <Text style={s.quote}>
                1. Open your band app (Mi Fitness, Zepp, Fitbit, Samsung Health, Noise, boAt){'\n'}
                2. Turn on “Sync to Health Connect”{'\n'}
                3. Grant FRIDAY read + background access below
              </Text>
            </View>

            <Pressable
              style={s.secondary}
              onPress={async () => {
                if (!FridayNotifications) return;
                const next = await FridayNotifications.requestHealthConnectPermissions();
                setHcStatus(next);
              }}
            >
              <Text style={s.secondaryText}>
                {hcStatus?.granted
                  ? `Health Connect granted (${hcStatus.grantedCount}/${hcStatus.totalCount}) ✓`
                  : 'Grant Health Connect Permissions'}
              </Text>
            </Pressable>

            <Pressable
              style={s.secondary}
              onPress={() => {
                FridayNotifications?.openUsageAccessSettings();
                setTimeout(() => setPerms(getPermissionStatuses()), 1500);
              }}
            >
              <Text style={s.secondaryText}>
                {perms.usageStats ? 'Usage Access granted ✓' : 'Enable Usage Access (app-open routine learning)'}
              </Text>
            </Pressable>

            <View style={s.pairRow}>
              <Pressable style={[s.secondary, s.flex]} onPress={() => setStep(3)}>
                <Text style={s.secondaryText}>← Back</Text>
              </Pressable>
              <Pressable style={[s.primary, s.flex]} onPress={finish}>
                <Text style={s.primaryText}>Start FRIDAY ✓</Text>
              </Pressable>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = (t: Theme) =>
  StyleSheet.create({
    screen: { flex: 1, backgroundColor: t.bg },
    content: { padding: 20, gap: 12 },
    brand: { color: t.accent, fontSize: 16, fontWeight: '800', letterSpacing: 4 },
    step: { color: t.muted, fontSize: 13, fontWeight: '600' },
    h1: { color: t.text, fontSize: 26, fontWeight: '800' },
    muted: { color: t.muted, lineHeight: 20 },
    label: { color: t.text, fontWeight: '600', marginTop: 6 },
    labelInline: { color: t.text, flex: 1, fontWeight: '600' },
    input: {
      backgroundColor: t.surface,
      color: t.text,
      borderRadius: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      padding: 12,
      fontSize: 15,
    },
    multi: { minHeight: 74, textAlignVertical: 'top' },
    pairRow: { flexDirection: 'row', gap: 10, marginTop: 6 },
    flex: { flex: 1 },
    quoteBox: { backgroundColor: t.surfaceAlt, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: t.accent },
    quote: { color: t.accent, fontSize: 16, fontWeight: '700', textAlign: 'center' },
    primary: { backgroundColor: t.accent, borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 6 },
    recordingBtn: { opacity: 0.75 },
    primaryText: { color: '#00131f', fontWeight: '800', fontSize: 15 },
    secondary: { borderWidth: 1, borderColor: t.accent, borderRadius: 12, padding: 13, alignItems: 'center' },
    secondaryText: { color: t.accent, fontWeight: '700' },
    switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 4 },
    rowCenter: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    ok: { color: '#3fb950', fontWeight: '700' },
    danger: { color: t.danger, fontWeight: '600' },
  });
