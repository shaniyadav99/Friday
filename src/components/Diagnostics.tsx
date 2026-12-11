// Settings → Diagnostics: one screen that explains "FRIDAY is not working".
// Every check shows ✓ / ✗ / !, why it matters, and a Fix button. "Share report" sends a plain-text
// report (no keys or tokens) you can paste to Claude on the laptop.

import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Share, Text, View } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import { getState } from '../lib/brain';
import { LAST_SYNC_KEY, syncBrainNow } from '../lib/brainSync';
import { getSetting } from '../lib/db';
import { getPermissionStatuses } from '../lib/phone';
import { getAiCredentials, getBrainConfig, type AppSettings } from '../lib/settings';
import type { Theme } from '../lib/theme';
import { SmallButton } from './MindCards';

type Level = 'ok' | 'fail' | 'warn';
interface Check {
  group: string;
  name: string;
  level: Level;
  detail: string;
  fix?: { label: string; run: () => void | Promise<unknown> };
}

const ICON: Record<Level, string> = { ok: '✓', fail: '✗', warn: '!' };

async function runChecks(db: SQLiteDatabase, settings: AppSettings | null): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);
  const native = FridayNotifications;

  // --- App
  add({
    group: 'App',
    name: 'FRIDAY native build',
    level: native ? 'ok' : 'fail',
    detail: native ? 'Native module loaded.' : 'Running without the native module (Expo Go?). Install the dev build: npx expo run:android.',
  });
  add({
    group: 'App',
    name: 'Onboarding finished',
    level: settings?.onboardingDone ? 'ok' : 'fail',
    detail: settings?.onboardingDone ? 'Done.' : 'Finish onboarding on the Mind tab.',
  });

  // --- Brain
  const cfg = await getBrainConfig();
  if (!cfg.configured) {
    const creds = await getAiCredentials();
    add({
      group: 'Brain',
      name: 'Brain connected',
      level: 'fail',
      detail: 'No brain URL/token. Settings → FRIDAY Brain. Without it FRIDAY is only a local chat assistant.',
    });
    add({
      group: 'Brain',
      name: 'Local AI key (fallback)',
      level: creds.hasAnyKey ? 'ok' : 'fail',
      detail: creds.hasAnyKey ? 'Groq/Gemini key present.' : 'No Groq or Gemini key — chat cannot answer at all.',
    });
  } else {
    const host = (() => {
      try {
        return new URL(cfg.url ?? '').host;
      } catch {
        return cfg.url ?? '';
      }
    })();
    const t0 = Date.now();
    try {
      const st = await getState();
      add({ group: 'Brain', name: 'Brain reachable', level: 'ok', detail: `${host} answered in ${Date.now() - t0} ms (brain time ${st.now}).` });
      add({
        group: 'Brain',
        name: 'Nightly reflection',
        level: st.lastReflection ? 'ok' : 'warn',
        detail: st.lastReflection ? `Last: ${new Date(st.lastReflection).toLocaleString()}` : 'Has not run yet (runs ~1 h after your usual bedtime).',
      });
      add({
        group: 'Brain',
        name: 'Routine learning',
        level: st.routine.confidence === 'none' ? 'warn' : 'ok',
        detail: `${st.routine.daysObserved} days observed, confidence ${st.routine.confidence}.`,
      });
    } catch (e) {
      const msg = (e as Error).message;
      add({
        group: 'Brain',
        name: 'Brain reachable',
        level: 'fail',
        detail: `${host}: ${msg}${/unauthor|401/i.test(msg) ? ' — token mismatch: re-enter FRIDAY_TOKEN.' : /timed out|network|fetch/i.test(msg) ? ' — check internet / URL.' : ''}`,
      });
    }

    const raw = await getSetting(db, LAST_SYNC_KEY);
    let last: { at: number; ok: boolean; eventsSent?: number; healthSent?: number; outbox?: number; error?: string } | null = null;
    try {
      last = raw ? JSON.parse(raw) : null;
    } catch {}
    const ageMin = last ? Math.round((Date.now() - last.at) / 60_000) : null;
    add({
      group: 'Brain',
      name: 'Background sync',
      level: !last ? 'warn' : !last.ok ? 'fail' : ageMin! > 60 ? 'warn' : 'ok',
      detail: !last
        ? 'Never synced yet.'
        : last.ok
          ? `${ageMin} min ago: ${last.eventsSent ?? 0} events, ${last.healthSent ?? 0} health samples, ${last.outbox ?? 0} messages.` +
            (ageMin! > 60 ? ' Background sync may be blocked by battery optimisation.' : '')
          : `${ageMin} min ago failed: ${last.error}`,
      fix: { label: 'Sync now', run: () => syncBrainNow(db, settings, { speakOutbox: false }) },
    });
    const q = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM brain_queue').catch(() => null);
    const queued = Number(q?.n ?? 0);
    add({
      group: 'Brain',
      name: 'Offline queue',
      level: queued > 20 ? 'warn' : 'ok',
      detail: queued ? `${queued} batches waiting to upload.` : 'Empty.',
    });
  }

  if (!native) return checks;

  // --- Background
  const bg = native.isBackgroundServiceRunning();
  add({
    group: 'Background',
    name: 'FRIDAY background service',
    level: bg ? 'ok' : settings?.backgroundEnabled ? 'fail' : 'warn',
    detail: bg ? 'Running.' : settings?.backgroundEnabled ? 'Enabled but not running.' : 'Off (wake word + live sync need it).',
    fix: !bg ? { label: 'Start', run: () => { native.startBackgroundService(); } } : undefined,
  });
  const battery = native.isIgnoringBatteryOptimizations();
  add({
    group: 'Background',
    name: 'Battery optimisation off',
    level: battery ? 'ok' : 'warn',
    detail: battery ? 'Android will not kill FRIDAY in the background.' : 'Android may stop background sync and alarms.',
    fix: !battery ? { label: 'Fix', run: () => native.openBatteryOptimizationSettings() } : undefined,
  });

  // --- Permissions
  const p = getPermissionStatuses();
  const perm = (name: string, ok: boolean, why: string, fix?: Check['fix'], optional = false) =>
    add({ group: 'Permissions', name, level: ok ? 'ok' : optional ? 'warn' : 'fail', detail: ok ? 'Granted.' : why, fix: ok ? undefined : fix });
  perm('Notification access', p.notificationAccess, 'FRIDAY cannot see messages/notifications.', { label: 'Open', run: () => native.openPermissionSettings() });
  perm('Notification listener connected', p.listenerConnected, 'Access granted but Android has not connected the listener — toggle access off/on or restart the phone.', undefined, true);
  perm('Post notifications', p.postNotifications, 'FRIDAY cannot show her messages to you.');
  perm('Microphone', p.recordAudio, 'Voice and wake word will not work.', undefined, true);
  perm('Contacts', p.contacts, 'She cannot match names to people.', undefined, true);
  perm('Call log / phone state', p.callLog && p.phoneState, 'She cannot learn from calls.', undefined, true);
  perm('Usage access', p.usageStats, 'She cannot learn your routine from app usage.', { label: 'Open', run: () => native.openUsageAccessSettings() }, true);
  perm('Display over apps', p.overlay, 'The floating island cannot show.', { label: 'Open', run: () => native.openOverlaySettings() }, true);
  perm('Accessibility (screen control)', p.accessibility, 'Optional: only needed to tap Send in WhatsApp after you confirm.', { label: 'Open', run: () => native.openAccessibilitySettings() }, true);

  // --- Wristband
  try {
    const hc = await native.getHealthConnectStatus();
    add({
      group: 'Wristband',
      name: 'Health Connect',
      level: hc.sdkStatus !== 'available' ? 'warn' : hc.granted ? (hc.backgroundGranted ? 'ok' : 'warn') : 'warn',
      detail:
        hc.sdkStatus !== 'available'
          ? `Health Connect ${hc.sdkStatus.replace('_', ' ')}.`
          : hc.granted
            ? `${hc.grantedCount}/${hc.totalCount} data types${hc.backgroundGranted ? ', background reading on.' : ' — background reading off, data only syncs while the app is open.'}`
            : 'Not connected — FRIDAY cannot monitor sleep / heart rate.',
      fix: hc.sdkStatus === 'available' && !(hc.granted && hc.backgroundGranted) ? { label: 'Connect', run: () => native.requestHealthConnectPermissions() } : undefined,
    });
  } catch (e) {
    add({ group: 'Wristband', name: 'Health Connect', level: 'warn', detail: (e as Error).message });
  }

  return checks;
}

function report(checks: Check[]) {
  const lines = [`FRIDAY diagnostics — ${new Date().toISOString()}`];
  let group = '';
  for (const c of checks) {
    if (c.group !== group) {
      group = c.group;
      lines.push('', `## ${group}`);
    }
    lines.push(`${ICON[c.level]} ${c.name}: ${c.detail}`);
  }
  return lines.join('\n');
}

export function DiagnosticsSheet({
  t,
  visible,
  onClose,
  db,
  settings,
}: {
  t: Theme;
  visible: boolean;
  onClose: () => void;
  db: SQLiteDatabase;
  settings: AppSettings | null;
}) {
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [running, setRunning] = useState(false);

  const run = useCallback(async () => {
    setRunning(true);
    try {
      setChecks(await runChecks(db, settings));
    } catch (e) {
      setChecks([{ group: 'App', name: 'Diagnostics', level: 'fail', detail: (e as Error).message }]);
    } finally {
      setRunning(false);
    }
  }, [db, settings]);

  useEffect(() => {
    if (visible) void run();
  }, [visible, run]);

  const color = (l: Level) => (l === 'ok' ? '#22C55E' : l === 'fail' ? t.danger : '#F59E0B');
  const fails = checks?.filter((c) => c.level === 'fail').length ?? 0;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: 48 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
          <Text style={{ color: t.text, fontSize: 24, fontWeight: '800' }}>Diagnostics</Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button">
            <Text style={{ color: t.accent, fontSize: 16 }}>Close</Text>
          </Pressable>
        </View>
        <Text style={{ color: t.muted, paddingHorizontal: 16, marginTop: 4 }}>
          {running ? 'Checking…' : checks ? (fails ? `${fails} problem${fails > 1 ? 's' : ''} found` : 'Everything essential works') : ''}
        </Text>
        <View style={{ flexDirection: 'row', paddingHorizontal: 16 }}>
          <SmallButton t={t} label="Run again" onPress={run} />
          {checks ? <SmallButton t={t} label="Share report" onPress={() => Share.share({ message: report(checks) })} /> : null}
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
          {running && !checks ? <ActivityIndicator color={t.accent} /> : null}
          {checks?.map((c, i) => (
            <View key={`${c.group}-${c.name}`}>
              {i === 0 || checks[i - 1].group !== c.group ? (
                <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1.2, marginTop: 18, marginBottom: 6 }}>
                  {c.group.toUpperCase()}
                </Text>
              ) : null}
              <View style={{ backgroundColor: t.surface, borderRadius: 12, padding: 12, marginBottom: 8, flexDirection: 'row' }}>
                <Text style={{ color: color(c.level), fontSize: 18, fontWeight: '800', width: 24 }}>{ICON[c.level]}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text, fontWeight: '600' }}>{c.name}</Text>
                  <Text style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>{c.detail}</Text>
                  {c.fix ? (
                    <SmallButton
                      t={t}
                      label={c.fix.label}
                      primary={c.level === 'fail'}
                      onPress={async () => {
                        try {
                          await c.fix!.run();
                        } finally {
                          setTimeout(run, 800);
                        }
                      }}
                    />
                  ) : null}
                </View>
              </View>
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}
