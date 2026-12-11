// Mind — FRIDAY's home screen. Not a chat box: what she's doing, what needs you, what she noticed,
// what she did for you, what's planned, and what she has learned (with ways to train her on every item).

import { useCallback, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect } from 'expo-router';
import { OnboardingFlow } from '../components/OnboardingFlow';
import { Card, FeedbackRow, ReadSheet, Section, SmallButton, TextSheet } from '../components/MindCards';
import { useSQLiteContext } from 'expo-sqlite';
import { executeBrainAction } from '../lib/deviceActions';
import { InterviewSheet } from '../components/Interview';
import {
  addPlanItem,
  answerBrainQuestion,
  approveTask,
  cancelTask,
  closeLoop,
  logMood,
  replanToday,
  retrainImportanceModel,
  setPlanItem,
  deleteRule,
  dismissObservation,
  getMind,
  savePlaybook,
  type BrainMind,
  type MindQuestion,
} from '../lib/brain';
import { getBrainConfig } from '../lib/settings';
import { useApp } from '../lib/AppContext';
import { useTheme, type Theme } from '../lib/theme';

export default function MindScreen() {
  const t = useTheme();
  const { settings, reload, islandPendingReplies, islandBrainActions } = useApp();
  const waitingConfirm = islandPendingReplies.length + islandBrainActions.length;
  const [mind, setMind] = useState<BrainMind | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [answering, setAnswering] = useState<MindQuestion | null>(null);
  const [editingPlaybook, setEditingPlaybook] = useState(false);
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [reading, setReading] = useState<{ id: number; kind: string; title: string; result: string } | null>(null);
  const [addingPlan, setAddingPlan] = useState(false);
  const db = useSQLiteContext();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const cfg = await getBrainConfig();
      setConfigured(cfg.configured);
      if (!cfg.configured) return;
      setMind(await getMind());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const say = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
    load();
  };

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      say(msg);
    } catch (e) {
      Alert.alert('FRIDAY', (e as Error).message);
    }
  };

  if (settings && !settings.onboardingDone) {
    return <OnboardingFlow settings={settings} onDone={reload} />;
  }

  const muted = { color: t.muted, fontSize: 13 } as const;
  const body = { color: t.text, fontSize: 15, lineHeight: 21 } as const;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} edges={['top']}>
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={t.accent} />}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 26, fontWeight: '800' }}>{mind?.greeting ?? 'FRIDAY'}</Text>
            <Text style={muted}>{mind?.now ?? ''}</Text>
          </View>
          <StatusDot t={t} working={mind?.status === 'working'} />
        </View>

        {toast ? (
          <Card t={t} accent>
            <Text style={body}>{toast}</Text>
          </Card>
        ) : null}

        {waitingConfirm ? (
          <Card t={t} accent>
            <Text style={body}>
              {waitingConfirm} message{waitingConfirm > 1 ? 's' : ''} ready — nothing is sent until you confirm.
            </Text>
            <SmallButton t={t} label="Review & confirm" primary onPress={() => router.push('/chat')} />
          </Card>
        ) : null}

        {configured === false ? (
          <Card t={t} accent>
            <Text style={[body, { fontWeight: '700' }]}>Connect FRIDAY's brain</Text>
            <Text style={[muted, { marginTop: 6 }]}>
              The Mind screen shows what FRIDAY is thinking and doing. Add the brain URL and token in Settings → Brain.
            </Text>
            <SmallButton t={t} label="Open Settings" primary onPress={() => router.push('/settings')} />
          </Card>
        ) : null}

        {error ? (
          <Card t={t}>
            <Text style={[body, { color: t.danger }]}>Can't reach the brain: {error}</Text>
            <View style={{ flexDirection: 'row' }}>
              <SmallButton t={t} label="Retry" onPress={load} />
              <SmallButton t={t} label="Diagnostics" onPress={() => router.push('/settings')} />
            </View>
          </Card>
        ) : null}

        {mind?.mood && !mind.mood.loggedToday ? (
          <Card t={t}>
            <Text style={[body, { fontWeight: '600' }]}>How are you feeling today?</Text>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
              {['😞', '😕', '😐', '🙂', '😄'].map((e, i) => (
                <Pressable
                  key={e}
                  onPress={() => act(() => logMood(i + 1), 'Thanks — noted.')}
                  accessibilityRole="button"
                  accessibilityLabel={`Mood ${i + 1} of 5`}
                  style={({ pressed }) => ({ padding: 8, opacity: pressed ? 0.5 : 1 })}
                >
                  <Text style={{ fontSize: 30 }}>{e}</Text>
                </Pressable>
              ))}
            </View>
            {mind.mood.estimate.confident ? (
              <Text style={[muted, { marginTop: 4 }]}>
                Her guess from your sleep & body signals: {mind.mood.estimate.mood}/5 mood, {mind.mood.estimate.energy}/5 energy
              </Text>
            ) : (
              <Text style={[muted, { marginTop: 4 }]}>One tap a day teaches her how sleep and your day affect you.</Text>
            )}
          </Card>
        ) : null}

        {mind?.interview && mind.interview.status !== 'done' ? (
          <Card t={t} accent>
            <Text style={[body, { fontWeight: '700' }]}>
              {mind.interview.status === 'not_started' ? 'Let FRIDAY get to know you' : 'Continue getting to know each other'}
            </Text>
            <Text style={[muted, { marginTop: 6 }]}>
              {mind.interview.status === 'not_started'
                ? '~15 minutes, 8 topics: goals, routine, people, learning, health, how to talk to you. The fastest way for her to understand you.'
                : `Topic ${mind.interview.progress.index} of ${mind.interview.progress.total} · ${mind.interview.saved} things learned so far.`}
            </Text>
            <SmallButton t={t} label={mind.interview.status === 'not_started' ? 'Start' : 'Continue'} primary onPress={() => setInterviewOpen(true)} />
          </Card>
        ) : null}

        {mind ? (
          <>
            {mind.working.length ? (
              <Section t={t} title="Working on">
                {mind.working.map((w) => (
                  <Card key={w.id} t={t}>
                    <Text style={body}>{w.what}</Text>
                    <Text style={muted}>{w.agent}</Text>
                  </Card>
                ))}
              </Section>
            ) : null}

            {mind.today ? (
              <Section t={t} title="Today" count={mind.today.items.length}>
                {mind.today.focus ? (
                  <Card t={t} accent>
                    <Text style={muted}>Focus</Text>
                    <Text style={[body, { marginTop: 4, fontWeight: '600' }]}>{mind.today.focus}</Text>
                  </Card>
                ) : null}
                {mind.today.items.map((it) => {
                  const done = it.status === 'done';
                  return (
                    <Pressable
                      key={it.id}
                      onPress={() => act(() => setPlanItem(it.id, done ? 'todo' : 'done'), done ? 'Marked not done.' : 'Nice — done ✓')}
                      onLongPress={() => act(() => setPlanItem(it.id, 'skip'), 'Skipped for today.')}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: done }}
                      style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}
                    >
                      <Text style={{ color: done ? t.accent : t.muted, fontSize: 18, width: 28 }}>{done ? '☑' : it.status === 'skipped' ? '⤼' : '☐'}</Text>
                      <Text style={[body, { flex: 1, textDecorationLine: done ? 'line-through' : 'none', opacity: done || it.status === 'skipped' ? 0.6 : 1 }]}>
                        {it.at ? `${it.at}  ` : ''}
                        {it.title}
                      </Text>
                      {it.source === 'carryover' ? <Text style={muted}>from yesterday</Text> : null}
                    </Pressable>
                  );
                })}
                {!mind.today.items.length ? <Empty t={t} text="No plan yet — she plans your day on your first unlock in the morning." /> : null}
                <View style={{ flexDirection: 'row' }}>
                  <SmallButton t={t} label="Add" onPress={() => setAddingPlan(true)} />
                  <SmallButton t={t} label="Re-plan" onPress={() => act(() => replanToday(), 'Re-planned today.')} />
                </View>
                {mind.today.week.total ? (
                  <Text style={[muted, { marginTop: 6 }]}>
                    Last 7 days: {mind.today.week.done}/{mind.today.week.total} done{mind.today.week.rate != null ? ` (${mind.today.week.rate}%)` : ''}
                  </Text>
                ) : null}
              </Section>
            ) : null}

            <Section t={t} title="Needs you" count={mind.needsYou.questions.length + mind.needsYou.loops.length + (mind.needsYou.approvals?.length ?? 0)}>
              {(mind.needsYou.approvals ?? []).map((a) => (
                <Card key={`ap${a.id}`} t={t} accent>
                  <Text style={muted}>She wants to do this on her own</Text>
                  <Text style={[body, { marginTop: 4 }]}>{a.title}</Text>
                  {a.reason ? <Text style={[muted, { marginTop: 4 }]}>Why: {a.reason}</Text> : null}
                  <View style={{ flexDirection: 'row' }}>
                    <SmallButton t={t} label="Go ahead" primary onPress={() => act(() => approveTask(a.id), 'On it.')} />
                    <SmallButton t={t} label="No" onPress={() => act(() => cancelTask(a.id), 'Cancelled.')} />
                  </View>
                </Card>
              ))}
              {mind.needsYou.questions.map((q) => (
                <Card key={`q${q.id}`} t={t} accent>
                  <Text style={muted}>FRIDAY wants to learn</Text>
                  <Text style={[body, { marginTop: 4 }]}>{q.question}</Text>
                  {q.why ? <Text style={[muted, { marginTop: 4 }]}>Why: {q.why}</Text> : null}
                  <SmallButton t={t} label="Answer" primary onPress={() => setAnswering(q)} />
                </Card>
              ))}
              {mind.needsYou.loops.map((l) => (
                <Card key={`l${l.id}`} t={t}>
                  <Text style={body}>{l.summary}</Text>
                  <Text style={muted}>
                    {[l.person, l.kind.replace('_', ' '), l.due ? `due ${l.due}` : ''].filter(Boolean).join(' · ')}
                  </Text>
                  <View style={{ flexDirection: 'row' }}>
                    <SmallButton t={t} label="Done" primary onPress={() => act(() => closeLoop(l.id), 'Closed.')} />
                    <SmallButton t={t} label="Drop" onPress={() => act(() => closeLoop(l.id, true), 'Dropped.')} />
                  </View>
                </Card>
              ))}
              {!mind.needsYou.questions.length && !mind.needsYou.loops.length && !mind.needsYou.approvals?.length ? (
                <Empty t={t} text="Nothing waiting on you." />
              ) : null}
            </Section>

            <Section t={t} title="Noticed" count={mind.noticed.length}>
              {mind.noticed.map((o) => (
                <Card key={o.id} t={t} accent={o.importance >= 4}>
                  <Text style={body}>{o.summary}</Text>
                  <Text style={muted}>
                    {o.when} · {o.source}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                    <FeedbackRow t={t} target="observation" id={o.id} onDone={say} />
                    <SmallButton t={t} label="Dismiss" onPress={() => act(() => dismissObservation(o.id), 'Dismissed.')} />
                  </View>
                </Card>
              ))}
              {!mind.noticed.length ? <Empty t={t} text="Nothing notable yet. She learns from your phone activity, calls, messages and wristband." /> : null}
            </Section>

            <Section t={t} title="Done for you">
              {(mind.doneForYou.tasks ?? []).map((tk) => (
                <Card key={`tk${tk.id}`} t={t}>
                  <Text style={muted}>
                    {tk.when} · {tk.kind.replace('_', ' ')}
                  </Text>
                  <Text style={[body, { marginTop: 4, fontWeight: '600' }]}>{tk.title}</Text>
                  <SmallButton t={t} label="Open" primary onPress={() => setReading(tk)} />
                </Card>
              ))}
              {mind.doneForYou.messages.map((m) => (
                <Card key={`m${m.id}`} t={t}>
                  <Text style={muted}>
                    {m.when} · {m.agent}
                  </Text>
                  <Text style={[body, { marginTop: 4 }]}>{m.body}</Text>
                  <FeedbackRow t={t} target="outbox" id={m.id} onDone={say} />
                </Card>
              ))}
              {mind.doneForYou.notes.map((n) => (
                <Card key={`n${n.id}`} t={t}>
                  <Text style={muted}>Research note · {n.when}</Text>
                  <Text style={[body, { marginTop: 4, fontWeight: '600' }]}>{n.title}</Text>
                </Card>
              ))}
              {mind.doneForYou.activity.slice(0, 5).map((a) => (
                <Text key={`a${a.id}`} style={[muted, { marginBottom: 6 }]}>
                  • {a.summary}
                </Text>
              ))}
              {mind.doneForYou.lastDay ? (
                <Card t={t}>
                  <Text style={muted}>Her diary · {mind.doneForYou.lastDay.day}</Text>
                  <Text style={[body, { marginTop: 4 }]}>{mind.doneForYou.lastDay.summary}</Text>
                </Card>
              ) : null}
              {!mind.doneForYou.messages.length && !mind.doneForYou.activity.length ? <Empty t={t} text="Nothing yet today." /> : null}
            </Section>

            {mind.goals.length ? (
              <Section t={t} title="Goals">
                {mind.goals.map((g) => (
                  <Card key={g.id} t={t}>
                    <Text style={body}>{g.title}</Text>
                    <Progress t={t} value={g.progress} />
                  </Card>
                ))}
              </Section>
            ) : null}

            <Section t={t} title="Planned" count={mind.planned.length}>
              {mind.planned.map((p) => (
                <View key={p.id} style={{ flexDirection: 'row', marginBottom: 8 }}>
                  <Text style={[muted, { width: 118 }]}>{p.at}</Text>
                  <Text style={[body, { flex: 1, fontSize: 14 }]}>{p.what}</Text>
                </View>
              ))}
            </Section>

            <Section t={t} title="What she has learned">
              <Card t={t}>
                <Text style={body}>
                  {mind.learned.facts} facts · {mind.learned.rules.length} rules · {mind.learned.questionsAnswered} answers
                </Text>
                <Text style={muted}>
                  This week: {mind.learned.correctionsThisWeek} corrections, 👍 {mind.learned.thumbsUpThisWeek} / 👎 {mind.learned.thumbsDownThisWeek}
                  {mind.learned.approvalRate != null ? ` (${mind.learned.approvalRate}% approved)` : ''} · routine confidence {mind.learned.routineConfidence}
                </Text>
              </Card>

              {mind.learned.models ? <ModelsCard t={t} models={mind.learned.models} /> : null}

              {mind.learned.rules.map((r) => (
                <Card key={`r${r.id}`} t={t}>
                  <Text style={body}>{r.text}</Text>
                  <Text style={muted}>Rule #{r.id} · fired {r.fired}×</Text>
                  <SmallButton
                    t={t}
                    label="Forget rule"
                    onPress={() =>
                      Alert.alert('Forget this rule?', r.text, [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Forget', style: 'destructive', onPress: () => act(() => deleteRule(r.id), 'Rule removed.') },
                      ])
                    }
                  />
                </Card>
              ))}

              <Card t={t}>
                <Text style={[body, { fontWeight: '700' }]}>How I work with you</Text>
                <Text style={[muted, { marginTop: 6 }]} numberOfLines={12}>
                  {mind.learned.playbook}
                </Text>
                <SmallButton t={t} label="Edit playbook" onPress={() => setEditingPlaybook(true)} />
              </Card>
              <Text style={[muted, { marginTop: 4 }]}>
                Teach her anything in chat: “whenever Mom calls twice, tell me right away”, “never remind me during work hours”, “I prefer DSA practice at night”.
              </Text>
            </Section>
          </>
        ) : null}
      </ScrollView>

      <Pressable
        onPress={() => router.push('/chat')}
        accessibilityRole="button"
        accessibilityLabel="Talk to FRIDAY"
        style={({ pressed }) => ({
          position: 'absolute',
          right: 20,
          bottom: 24,
          backgroundColor: t.accent,
          borderRadius: 999,
          paddingHorizontal: 20,
          paddingVertical: 14,
          opacity: pressed ? 0.8 : 1,
          elevation: 6,
        })}
      >
        <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>Talk to FRIDAY</Text>
      </Pressable>

      {reading ? <TaskResult t={t} task={reading} onClose={() => setReading(null)} onSend={(person, text) => {
        Alert.alert(`Send to ${person}?`, text, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Send', onPress: () => act(() => executeBrainAction(db, { type: 'send_whatsapp', contact: person, message: text }), `Opening WhatsApp for ${person}…`) },
        ]);
      }} /> : null}
      <TextSheet
        t={t}
        visible={addingPlan}
        title="Add to today"
        hint="e.g. “Call the bank 4pm” or “30 min DSA”"
        submitLabel="Add"
        onCancel={() => setAddingPlan(false)}
        onSubmit={(text) => {
          setAddingPlan(false);
          const m = text.match(/\b(\d{1,2}):(\d{2})\b/);
          act(() => addPlanItem(text, m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''), 'Added.');
        }}
      />
      <InterviewSheet
        t={t}
        visible={interviewOpen}
        speakQuestions={!!settings?.speakReplies}
        onClose={() => {
          setInterviewOpen(false);
          load();
        }}
      />
      <TextSheet
        t={t}
        visible={!!answering}
        title="Answer FRIDAY"
        hint={answering?.question}
        submitLabel="Send"
        onCancel={() => setAnswering(null)}
        onSubmit={(text) => {
          const q = answering;
          setAnswering(null);
          if (q) act(() => answerBrainQuestion(q.id, text), 'Thanks — she learned that.');
        }}
      />
      <TextSheet
        t={t}
        visible={editingPlaybook}
        title="How FRIDAY works with you"
        hint="Edit freely. Keep the ## section headings."
        initial={mind?.learned.playbook ?? ''}
        submitLabel="Save"
        tall
        onCancel={() => setEditingPlaybook(false)}
        onSubmit={(text) => {
          setEditingPlaybook(false);
          act(() => savePlaybook(text), 'Playbook saved.');
        }}
      />
    </SafeAreaView>
  );
}

function TaskResult({
  t,
  task,
  onClose,
  onSend,
}: {
  t: Theme;
  task: { kind: string; title: string; result: string };
  onClose: () => void;
  onSend: (person: string, text: string) => void;
}) {
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  let parsed: { questions?: { topic?: string; q: string; hint?: string; answer?: string }[]; drafts?: { person: string; draft: string }[]; focus?: string; items?: string[] } | null = null;
  try {
    parsed = task.result.trim().startsWith('{') ? JSON.parse(task.result) : null;
  } catch {}
  const text = { color: t.text, fontSize: 15, lineHeight: 22 } as const;
  return (
    <ReadSheet t={t} title={task.title} body={parsed ? undefined : task.result} onClose={onClose}>
      {parsed?.questions?.map((q, i) => (
        <Card key={i} t={t}>
          {q.topic ? <Text style={{ color: t.muted, fontSize: 12 }}>{q.topic}</Text> : null}
          <Text style={[text, { marginTop: 4 }]}>
            {i + 1}. {q.q}
          </Text>
          {revealed[i] ? (
            <Text style={[text, { color: t.accent, marginTop: 6 }]}>{q.answer}</Text>
          ) : (
            <View style={{ flexDirection: 'row' }}>
              {q.hint ? <SmallButton t={t} label="Hint" onPress={() => Alert.alert('Hint', q.hint!)} /> : null}
              <SmallButton t={t} label="Show answer" onPress={() => setRevealed((r) => ({ ...r, [i]: true }))} />
            </View>
          )}
        </Card>
      ))}
      {parsed?.drafts?.map((d, i) => (
        <Card key={i} t={t}>
          <Text style={{ color: t.muted, fontSize: 12 }}>To {d.person}</Text>
          <Text style={[text, { marginTop: 4 }]}>{d.draft}</Text>
          <SmallButton t={t} label="Send via WhatsApp" primary onPress={() => onSend(d.person, d.draft)} />
        </Card>
      ))}
      {parsed?.drafts && !parsed.drafts.length ? <Text style={text}>Nobody is waiting on a reply.</Text> : null}
      {parsed?.focus || parsed?.items ? (
        <>
          {parsed.focus ? <Text style={[text, { fontWeight: '700' }]}>{parsed.focus}</Text> : null}
          {parsed.items?.map((it, i) => (
            <Text key={i} style={[text, { marginTop: 6 }]}>
              • {it}
            </Text>
          ))}
        </>
      ) : null}
    </ReadSheet>
  );
}

function ModelsCard({ t, models }: { t: Theme; models: NonNullable<BrainMind['learned']['models']> }) {
  const line = { color: t.muted, fontSize: 13, marginTop: 4 } as const;
  const mode = (m: string) => (m === 'active' ? 'deciding on her own' : 'still learning');
  return (
    <Card t={t}>
      <Text style={{ color: t.text, fontSize: 15, fontWeight: '700' }}>Her own models</Text>
      <Text style={line}>
        What matters to you: {models.importance.accuracy}% accurate on {models.importance.learnedFrom} signals · {mode(models.importance.mode)}
      </Text>
      <Text style={line}>
        Understanding requests: {models.router.accuracy}% on {models.router.learnedFrom} · {mode(models.router.mode)}
      </Text>
      {models.timing.length ? (
        <Text style={line}>Best times to reach you: {models.timing.map((s) => `${s.hour}:00`).join(', ')}</Text>
      ) : null}
      {models.people.length ? (
        <Text style={line}>
          Important people: {models.people.filter((p) => p.tier === 'close').map((p) => p.person).join(', ') || 'still learning'}
        </Text>
      ) : null}
      {models.report?.week?.n ? (
        <Text style={line}>
          Honest score this week: {models.report.week.accuracy}% right on {models.report.week.n} things you judged (caught {models.report.week.recall ?? '–'}% of what mattered)
        </Text>
      ) : null}
      <Text style={line}>Every 👍 / 👎 / dismiss trains these directly.</Text>
      <SmallButton
        t={t}
        label="Rebuild from my feedback"
        onPress={() =>
          retrainImportanceModel()
            .then((r) => Alert.alert('Rebuilt', `Learned again from ${r.examples} signals.`))
            .catch((e) => Alert.alert('FRIDAY', (e as Error).message))
        }
      />
    </Card>
  );
}

function StatusDot({ t, working }: { t: Theme; working: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: working ? t.accent : t.muted, marginRight: 6 }} />
      <Text style={{ color: t.muted, fontSize: 13 }}>{working ? 'working' : 'listening'}</Text>
    </View>
  );
}

function Progress({ t, value }: { t: Theme; value: number }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <View style={{ height: 6, backgroundColor: t.surfaceAlt, borderRadius: 3, marginTop: 8, overflow: 'hidden' }}>
      <View style={{ width: `${v}%`, height: 6, backgroundColor: t.accent }} />
    </View>
  );
}

function Empty({ t, text }: { t: Theme; text: string }) {
  return <Text style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>{text}</Text>;
}
