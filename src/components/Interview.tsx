// Getting-to-know-you interview (first day as colleagues). Question → your answer → FRIDAY saves what
// she learned and asks a follow-up or moves on. Type, or use the keyboard's mic to speak.

import { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { interviewAction, type InterviewView } from '../lib/brain';
import { speak } from '../lib/speech';
import type { Theme } from '../lib/theme';
import { SmallButton } from './MindCards';

export function InterviewSheet({
  t,
  visible,
  speakQuestions,
  onClose,
}: {
  t: Theme;
  visible: boolean;
  speakQuestions: boolean;
  onClose: () => void;
}) {
  const [view, setView] = useState<InterviewView | null>(null);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const step = async (action: 'start' | 'answer' | 'skip' | 'pause' | 'restart', text = '') => {
    setBusy(true);
    setError(null);
    try {
      const v = await interviewAction(action, text);
      setView(v);
      setAnswer('');
      if (action === 'pause' || v.status === 'done') {
        if (v.reply && speakQuestions) void speak(v.reply).catch(() => {});
        if (action === 'pause') onClose();
        return;
      }
      const say = [v.reply, v.question].filter(Boolean).join(' ');
      if (speakQuestions && say) void speak(say).catch(() => {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (visible) void step('start');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const done = view?.status === 'done';

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => (done ? onClose() : step('pause'))}>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={{ paddingTop: 48, paddingHorizontal: 18, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ color: t.muted, fontWeight: '700', letterSpacing: 1 }}>
            GETTING TO KNOW YOU{view ? `  ·  ${view.progress.index}/${view.progress.total}` : ''}
          </Text>
          <Pressable onPress={() => (done ? onClose() : step('pause'))} hitSlop={10} accessibilityRole="button">
            <Text style={{ color: t.accent, fontSize: 16 }}>{done ? 'Close' : 'Pause'}</Text>
          </Pressable>
        </View>
        {view ? (
          <View style={{ height: 4, backgroundColor: t.surfaceAlt, marginHorizontal: 18, marginTop: 10, borderRadius: 2 }}>
            <View style={{ height: 4, width: `${(Math.min(view.progress.index - (done ? 0 : 1), view.progress.total) / view.progress.total) * 100}%`, backgroundColor: t.accent, borderRadius: 2 }} />
          </View>
        ) : null}

        <ScrollView contentContainerStyle={{ padding: 18, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {view?.reply ? <Text style={{ color: t.muted, fontSize: 15, marginBottom: 12 }}>{view.reply}</Text> : null}
          {done ? (
            <>
              <Text style={{ color: t.text, fontSize: 22, fontWeight: '700', lineHeight: 30 }}>All done 🎉</Text>
              <Text style={{ color: t.muted, marginTop: 8 }}>
                She saved {view?.saved ?? 0} things about you. Check them on the Mind screen and correct anything wrong.
              </Text>
              <SmallButton t={t} label="Back to Mind" primary onPress={onClose} />
            </>
          ) : (
            <Text style={{ color: t.text, fontSize: 22, fontWeight: '700', lineHeight: 30 }}>{view?.question ?? ''}</Text>
          )}
          {busy ? <ActivityIndicator style={{ marginTop: 20 }} color={t.accent} /> : null}
          {error ? <Text style={{ color: t.danger, marginTop: 12 }}>{error}</Text> : null}
        </ScrollView>

        {!done ? (
          <View style={{ padding: 18, paddingBottom: 28 }}>
            <TextInput
              value={answer}
              onChangeText={setAnswer}
              multiline
              editable={!busy}
              placeholder="Type, or tap the keyboard mic to speak…"
              placeholderTextColor={t.muted}
              style={{ color: t.text, backgroundColor: t.surface, borderRadius: 14, padding: 14, minHeight: 90, maxHeight: 180, textAlignVertical: 'top' }}
            />
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <SmallButton t={t} label="Skip topic" onPress={() => !busy && step('skip')} />
              <SmallButton t={t} label="Send" primary onPress={() => !busy && answer.trim() && step('answer', answer.trim())} />
            </View>
          </View>
        ) : null}
      </KeyboardAvoidingView>
    </Modal>
  );
}
