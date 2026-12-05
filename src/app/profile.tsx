// Intern Training Notebook: teach FRIDAY about yourself, the people in your life,
// and review/prune what she has learned.

import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useFocusEffect } from 'expo-router';
import {
  deleteMemory,
  deletePerson,
  getMemories,
  getPeople,
  upsertPerson,
  type Memory,
  type PersonProfile,
} from '../lib/db';
import { syncPeopleHintsToNative } from '../lib/phone';
import { loadSettings, saveProfile, type Profile } from '../lib/settings';
import { useApp } from '../lib/AppContext';
import { useTheme, type Theme } from '../lib/theme';

export default function ProfileScreen() {
  const db = useSQLiteContext();
  const t = useTheme();
  const s = styles(t);
  const { reload } = useApp();

  const [profile, setProfile] = useState<Profile>({ userName: '', aboutMe: '', replyStyle: '' });
  const [memories, setMemories] = useState<Memory[]>([]);
  const [people, setPeople] = useState<PersonProfile[]>([]);
  const [saved, setSaved] = useState(false);

  const [pName, setPName] = useState('');
  const [pRel, setPRel] = useState('');
  const [pTone, setPTone] = useState('');
  const [pPriority, setPPriority] = useState<'vip' | 'normal' | 'low'>('normal');

  const loadAll = useCallback(async () => {
    const [settings, mems, ppl] = await Promise.all([loadSettings(db), getMemories(db), getPeople(db)]);
    setProfile(settings.profile);
    setMemories(mems);
    setPeople(ppl);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadAll();
    }, [loadAll]),
  );

  const update = (field: keyof Profile) => (value: string) => {
    setSaved(false);
    setProfile((p) => ({ ...p, [field]: value }));
  };

  const save = async () => {
    await saveProfile(db, profile);
    await reload();
    setSaved(true);
  };

  const addPerson = async () => {
    if (!pName.trim()) return;
    await upsertPerson(db, {
      name: pName.trim(),
      relationship: pRel.trim(),
      priority: pPriority,
      replyTone: pTone.trim(),
    });
    await syncPeopleHintsToNative(db);
    setPName('');
    setPRel('');
    setPTone('');
    setPPriority('normal');
    await loadAll();
  };

  const removePerson = (p: PersonProfile) => {
    Alert.alert('Remove person?', `${p.name}${p.relationship ? ` (${p.relationship})` : ''}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          await deletePerson(db, p.id);
          await syncPeopleHintsToNative(db);
          await loadAll();
        },
      },
    ]);
  };

  const removeMemory = (m: Memory) => {
    Alert.alert('Forget this?', m.fact, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Forget',
        style: 'destructive',
        onPress: async () => {
          await deleteMemory(db, m.id);
          setMemories(await getMemories(db));
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <Text style={s.h1}>Intern Training</Text>
        <Text style={s.muted}>
          The more you talk to FRIDAY or fill in below, the better trained she becomes — just like a real human intern.
        </Text>

        <Text style={s.label}>What should FRIDAY call you?</Text>
        <TextInput style={s.input} value={profile.userName} onChangeText={update('userName')} placeholder="e.g. Shani" placeholderTextColor={t.muted} />

        <Text style={s.label}>About you</Text>
        <TextInput
          style={[s.input, s.multiline]}
          value={profile.aboutMe}
          onChangeText={update('aboutMe')}
          placeholder="City, routine, goals, daily schedule…"
          placeholderTextColor={t.muted}
          multiline
        />

        <Text style={s.label}>Default reply style</Text>
        <TextInput
          style={[s.input, s.multiline]}
          value={profile.replyStyle}
          onChangeText={update('replyStyle')}
          placeholder="e.g. Short and warm, Hinglish with close friends, polite English with others"
          placeholderTextColor={t.muted}
          multiline
        />

        <Pressable style={s.button} onPress={save} accessibilityRole="button">
          <Text style={s.buttonText}>{saved ? 'Saved ✓' : 'Save profile'}</Text>
        </Pressable>

        <Text style={[s.h2, s.section]}>People FRIDAY knows ({people.length})</Text>
        <Text style={s.muted}>
          VIP people are announced with priority on calls and messages. FRIDAY also learns people automatically when you mention them in chat.
        </Text>

        <View style={s.card}>
          <TextInput style={s.input} value={pName} onChangeText={setPName} placeholder="Contact name (exact as in phone/WhatsApp)" placeholderTextColor={t.muted} />
          <TextInput style={s.input} value={pRel} onChangeText={setPRel} placeholder="Who are they? (e.g. Mom, Best friend)" placeholderTextColor={t.muted} />
          <TextInput style={s.input} value={pTone} onChangeText={setPTone} placeholder="Reply tone (e.g. Casual Hinglish, respectful)" placeholderTextColor={t.muted} />
          <View style={s.prioRow}>
            {(['vip', 'normal', 'low'] as const).map((lvl) => (
              <Pressable key={lvl} onPress={() => setPPriority(lvl)} style={[s.prioBtn, pPriority === lvl && s.prioActive]}>
                <Text style={[s.prioText, pPriority === lvl && s.prioTextActive]}>{lvl.toUpperCase()}</Text>
              </Pressable>
            ))}
          </View>
          <Pressable style={[s.secondary, !pName.trim() && s.disabled]} onPress={addPerson} disabled={!pName.trim()}>
            <Text style={s.secondaryText}>Add / update person</Text>
          </Pressable>
        </View>

        {people.map((p) => (
          <Pressable key={p.id} onLongPress={() => removePerson(p)} style={s.memory}>
            <View style={s.rowBetween}>
              <Text style={s.personName}>
                {p.name}
                {p.relationship ? ` · ${p.relationship}` : ''}
              </Text>
              <Text style={s.badge}>{p.priority.toUpperCase()}</Text>
            </View>
            {p.reply_tone ? <Text style={s.muted}>Tone: {p.reply_tone}</Text> : null}
            {p.notes ? <Text style={s.muted}>{p.notes}</Text> : null}
          </Pressable>
        ))}

        <Text style={[s.h2, s.section]}>Learned rules & memories ({memories.length})</Text>
        <Text style={s.muted}>Automatically captured when you teach or correct FRIDAY in chat. Long-press to forget.</Text>
        {memories.length === 0 ? (
          <Text style={[s.muted, s.emptyMemories]}>Nothing yet. Talk to FRIDAY and correct or guide her — she learns as she goes.</Text>
        ) : (
          memories.map((m) => (
            <Pressable key={m.id} onLongPress={() => removeMemory(m)} style={s.memory} accessibilityHint="Long press to forget">
              <Text style={s.memoryText}>{m.fact}</Text>
            </Pressable>
          ))
        )}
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
    h2: { color: t.text, fontSize: 18, fontWeight: '700' },
    section: { marginTop: 24 },
    muted: { color: t.muted, lineHeight: 20 },
    label: { color: t.text, fontWeight: '600', marginTop: 12 },
    input: {
      backgroundColor: t.surface,
      color: t.text,
      borderRadius: 10,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: t.border,
      padding: 12,
      fontSize: 15,
    },
    multiline: { minHeight: 84, textAlignVertical: 'top' },
    button: { backgroundColor: t.accent, borderRadius: 10, padding: 14, alignItems: 'center', marginTop: 14 },
    buttonText: { color: '#00131f', fontWeight: '700', fontSize: 16 },
    card: { backgroundColor: t.surfaceAlt, borderRadius: 12, padding: 12, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    prioRow: { flexDirection: 'row', gap: 8 },
    prioBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: t.border, alignItems: 'center', backgroundColor: t.surface },
    prioActive: { borderColor: t.accent, backgroundColor: t.surfaceAlt },
    prioText: { color: t.muted, fontWeight: '700', fontSize: 12 },
    prioTextActive: { color: t.accent },
    secondary: { borderWidth: 1, borderColor: t.accent, borderRadius: 10, padding: 11, alignItems: 'center' },
    secondaryText: { color: t.accent, fontWeight: '700' },
    disabled: { opacity: 0.4 },
    rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    personName: { color: t.text, fontWeight: '700', fontSize: 15 },
    badge: { color: t.accent, fontSize: 11, fontWeight: '800' },
    emptyMemories: { marginTop: 8 },
    memory: { backgroundColor: t.surface, borderRadius: 10, padding: 12, gap: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    memoryText: { color: t.text },
    bottomSpace: { height: 40 },
  });
