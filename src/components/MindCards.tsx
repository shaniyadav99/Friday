// Building blocks for the Mind screen: section, card, feedback row (👍 / 👎 / Correct) and the correction sheet.

import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { sendFeedback, type FeedbackTarget } from '../lib/brain';
import type { Theme } from '../lib/theme';

export function Section({ t, title, count, children }: { t: Theme; title: string; count?: number; children: ReactNode }) {
  return (
    <View style={{ marginTop: 22 }}>
      <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 1.2, marginBottom: 8 }}>
        {title.toUpperCase()}
        {count ? `  ·  ${count}` : ''}
      </Text>
      {children}
    </View>
  );
}

export function Card({ t, children, accent }: { t: Theme; children: ReactNode; accent?: boolean }) {
  return (
    <View
      style={{
        backgroundColor: t.surface,
        borderColor: accent ? t.accent : t.border,
        borderWidth: StyleSheet.hairlineWidth * (accent ? 3 : 1),
        borderRadius: 14,
        padding: 14,
        marginBottom: 10,
      }}
    >
      {children}
    </View>
  );
}

export function SmallButton({ t, label, onPress, primary }: { t: Theme; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      hitSlop={6}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 999,
        backgroundColor: primary ? t.accent : t.surfaceAlt,
        opacity: pressed ? 0.7 : 1,
        marginRight: 8,
        marginTop: 8,
      })}
    >
      <Text style={{ color: primary ? '#fff' : t.text, fontSize: 13, fontWeight: '600' }}>{label}</Text>
    </Pressable>
  );
}

/** 👍 / 👎 / Correct — every piece of FRIDAY's output can be trained. */
export function FeedbackRow({
  t,
  target,
  id,
  onDone,
}: {
  t: Theme;
  target: FeedbackTarget;
  id: number;
  onDone: (applied: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [correcting, setCorrecting] = useState(false);

  const send = async (rating: -1 | 0 | 1, correction?: string) => {
    setBusy(true);
    try {
      const res = await sendFeedback({ target_type: target, target_id: id, rating, correction });
      onDone(res.applied || 'Noted.');
    } catch (e) {
      onDone(`Couldn't send feedback: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      setCorrecting(false);
    }
  };

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }}>
      {busy ? (
        <ActivityIndicator style={{ marginTop: 8 }} color={t.accent} />
      ) : (
        <>
          <SmallButton t={t} label="👍" onPress={() => send(1)} />
          <SmallButton t={t} label="👎" onPress={() => send(-1)} />
          <SmallButton t={t} label="Correct" onPress={() => setCorrecting(true)} />
        </>
      )}
      <TextSheet
        t={t}
        visible={correcting}
        title="Teach FRIDAY"
        hint="What should she have done instead? e.g. “Don't alert me about group chats, only direct messages.”"
        submitLabel="Teach"
        onCancel={() => setCorrecting(false)}
        onSubmit={(text) => send(-1, text)}
      />
    </View>
  );
}

/** Bottom sheet with a multi-line text box (corrections, answers, playbook edits). */
export function TextSheet({
  t,
  visible,
  title,
  hint,
  initial = '',
  submitLabel,
  onCancel,
  onSubmit,
  tall,
}: {
  t: Theme;
  visible: boolean;
  title: string;
  hint?: string;
  initial?: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (text: string) => void;
  tall?: boolean;
}) {
  const [text, setText] = useState(initial);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel} onShow={() => setText(initial)}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' }}>
        <View style={{ backgroundColor: t.surface, padding: 18, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
          <Text style={{ color: t.text, fontSize: 18, fontWeight: '700' }}>{title}</Text>
          {hint ? <Text style={{ color: t.muted, marginTop: 6 }}>{hint}</Text> : null}
          <TextInput
            value={text}
            onChangeText={setText}
            multiline
            autoFocus
            style={{
              color: t.text,
              backgroundColor: t.surfaceAlt,
              borderRadius: 12,
              padding: 12,
              marginTop: 12,
              minHeight: tall ? 320 : 100,
              maxHeight: tall ? 460 : 200,
              textAlignVertical: 'top',
            }}
            placeholderTextColor={t.muted}
            placeholder="Type here…"
          />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
            <SmallButton t={t} label="Cancel" onPress={onCancel} />
            <SmallButton t={t} label={submitLabel} primary onPress={() => text.trim() && onSubmit(text.trim())} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** Full-screen reader for task results (research reports, quizzes, drafts, weekly report). */
export function ReadSheet({ t, title, body, onClose, children }: { t: Theme; title: string; body?: string; onClose: () => void; children?: ReactNode }) {
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: t.bg, paddingTop: 48 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 18, alignItems: 'center' }}>
          <Text style={{ color: t.text, fontSize: 20, fontWeight: '800', flex: 1 }} numberOfLines={2}>
            {title}
          </Text>
          <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button">
            <Text style={{ color: t.accent, fontSize: 16 }}>Close</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 60 }}>
          {body ? <Text style={{ color: t.text, fontSize: 15, lineHeight: 22 }} selectable>{body}</Text> : null}
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}
