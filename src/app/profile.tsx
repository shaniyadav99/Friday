// Teach FRIDAY about yourself + see/delete what she remembers.

import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useFocusEffect } from 'expo-router';
import { deleteMemory, getMemories, type Memory } from '../lib/db';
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
  const [saved, setSaved] = useState(false);

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const settings = await loadSettings(db);
        setProfile(settings.profile);
        setMemories(await getMemories(db));
      })();
    }, [db]),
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

  const remove = (m: Memory) => {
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
        <Text style={s.h1}>Profile</Text>
        <Text style={s.muted}>The more FRIDAY knows, the better she helps. This stays on your phone and is sent to Gemini with each request.</Text>

        <Text style={s.label}>What should FRIDAY call you?</Text>
        <TextInput style={s.input} value={profile.userName} onChangeText={update('userName')} placeholder="e.g. Shani" placeholderTextColor={t.muted} />

        <Text style={s.label}>About you</Text>
        <TextInput
          style={[s.input, s.multiline]}
          value={profile.aboutMe}
          onChangeText={update('aboutMe')}
          placeholder="Job, city, routine, goals, important people…"
          placeholderTextColor={t.muted}
          multiline
        />

        <Text style={s.label}>How you reply to people (used later for replies on your behalf)</Text>
        <TextInput
          style={[s.input, s.multiline]}
          value={profile.replyStyle}
          onChangeText={update('replyStyle')}
          placeholder="e.g. Short and friendly, Hinglish with friends, formal with work contacts, no emojis"
          placeholderTextColor={t.muted}
          multiline
        />

        <Pressable style={s.button} onPress={save} accessibilityRole="button">
          <Text style={s.buttonText}>{saved ? 'Saved ✓' : 'Save profile'}</Text>
        </Pressable>

        <Text style={[s.h2, s.section]}>What FRIDAY remembers ({memories.length})</Text>
        <Text style={s.muted}>She saves these when you tell her things in chat. Long-press to forget one.</Text>
        {memories.length === 0 ? (
          <Text style={[s.muted, s.emptyMemories]}>Nothing yet. Try telling her “Remember I prefer short replies.”</Text>
        ) : (
          memories.map((m) => (
            <Pressable key={m.id} onLongPress={() => remove(m)} style={s.memory} accessibilityHint="Long press to forget">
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
      fontSize: 16,
    },
    multiline: { minHeight: 90, textAlignVertical: 'top' },
    button: { backgroundColor: t.accent, borderRadius: 10, padding: 14, alignItems: 'center', marginTop: 16 },
    buttonText: { color: '#00131f', fontWeight: '700', fontSize: 16 },
    emptyMemories: { marginTop: 8 },
    memory: { backgroundColor: t.surface, borderRadius: 10, padding: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border },
    memoryText: { color: t.text },
    bottomSpace: { height: 40 },
  });
