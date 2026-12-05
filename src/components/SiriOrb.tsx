// Full-hero Siri-style animated plasma orb with rotating energy halo and reactive wave bars.

import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import type { AssistantPhase } from '../lib/AppContext';

const PHASE_META: Record<
  AssistantPhase,
  { primary: string; secondary: string; halo: string; label: string }
> = {
  idle: {
    primary: '#38BDF8',
    secondary: '#818CF8',
    halo: 'rgba(56, 189, 248, 0.18)',
    label: 'Tap orb or say “Hey FRIDAY”',
  },
  listening: {
    primary: '#22D3EE',
    secondary: '#F472B6',
    halo: 'rgba(34, 211, 238, 0.30)',
    label: 'Listening… speak now',
  },
  thinking: {
    primary: '#A78BFA',
    secondary: '#38BDF8',
    halo: 'rgba(167, 139, 250, 0.28)',
    label: 'On it, Boss…',
  },
  speaking: {
    primary: '#2DD4BF',
    secondary: '#38BDF8',
    halo: 'rgba(45, 212, 191, 0.28)',
    label: 'Speaking… tap to stop',
  },
};

const BAR_HEIGHTS = [16, 28, 38, 28, 16];

export function SiriOrb({
  phase,
  onPress,
}: {
  phase: AssistantPhase;
  onPress: () => void;
}) {
  const pulse = useRef(new Animated.Value(1)).current;
  const spin = useRef(new Animated.Value(0)).current;
  const ringScale = useRef(new Animated.Value(1)).current;
  const ringOpacity = useRef(new Animated.Value(0.65)).current;
  const bars = useRef(BAR_HEIGHTS.map(() => new Animated.Value(0.45))).current;
  const meta = PHASE_META[phase];

  useEffect(() => {
    pulse.stopAnimation();
    spin.stopAnimation();
    ringScale.stopAnimation();
    ringOpacity.stopAnimation();
    bars.forEach((b) => b.stopAnimation());

    const speed =
      phase === 'listening' ? 320 : phase === 'speaking' ? 340 : phase === 'thinking' ? 480 : 1700;
    const scaleMax = phase === 'idle' ? 1.07 : 1.16;

    const mainAnim = Animated.loop(
      Animated.parallel([
        Animated.sequence([
          Animated.timing(pulse, { toValue: scaleMax, duration: speed, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
          Animated.timing(pulse, { toValue: 1, duration: speed, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        ]),
        Animated.sequence([
          Animated.timing(ringScale, { toValue: phase === 'idle' ? 1.24 : 1.42, duration: speed * 1.15, easing: Easing.out(Easing.ease), useNativeDriver: true }),
          Animated.timing(ringScale, { toValue: 1, duration: 0, useNativeDriver: true }),
        ]),
        Animated.sequence([
          Animated.timing(ringOpacity, { toValue: 0, duration: speed * 1.15, useNativeDriver: true }),
          Animated.timing(ringOpacity, { toValue: 0.7, duration: 0, useNativeDriver: true }),
        ]),
      ]),
    );

    const spinAnim = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: phase === 'thinking' ? 1600 : phase === 'idle' ? 7500 : 3200,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );

    const barAnims = bars.map((bar, idx) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(idx * 75),
          Animated.timing(bar, {
            toValue: phase === 'idle' ? 0.58 : 1.15,
            duration: phase === 'idle' ? 950 : 250 + (idx % 3) * 55,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(bar, {
            toValue: phase === 'idle' ? 0.32 : 0.35,
            duration: phase === 'idle' ? 950 : 250 + (idx % 3) * 55,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      ),
    );

    mainAnim.start();
    spinAnim.start();
    barAnims.forEach((a) => a.start());
    return () => {
      mainAnim.stop();
      spinAnim.stop();
      barAnims.forEach((a) => a.stop());
    };
  }, [bars, phase, pulse, ringOpacity, ringScale, spin]);

  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <View style={styles.wrap}>
      <Pressable onPress={onPress} style={styles.touch} accessibilityRole="button" accessibilityLabel="FRIDAY Voice Orb">
        <Animated.View
          style={[
            styles.outerPulse,
            {
              borderColor: meta.primary,
              transform: [{ scale: ringScale }],
              opacity: ringOpacity,
            },
          ]}
        />
        <Animated.View
          style={[
            styles.spinRing,
            {
              borderTopColor: meta.primary,
              borderRightColor: meta.secondary,
              borderBottomColor: 'transparent',
              borderLeftColor: meta.secondary,
              transform: [{ rotate }, { scale: pulse }],
            },
          ]}
        />
        <Animated.View
          style={[
            styles.halo,
            {
              backgroundColor: meta.halo,
              transform: [{ scale: pulse }],
            },
          ]}
        >
          <View style={[styles.core, { borderColor: meta.primary }]}>
            <View style={styles.barsRow}>
              {bars.map((val, idx) => (
                <Animated.View
                  key={idx}
                  style={[
                    styles.waveBar,
                    {
                      height: BAR_HEIGHTS[idx],
                      backgroundColor: idx % 2 === 0 ? meta.primary : meta.secondary,
                      transform: [{ scaleY: val }],
                    },
                  ]}
                />
              ))}
            </View>
          </View>
        </Animated.View>
      </Pressable>
      <Text style={[styles.caption, { color: meta.primary }]}>{meta.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  touch: { width: 210, height: 210, alignItems: 'center', justifyContent: 'center' },
  outerPulse: {
    position: 'absolute',
    width: 158,
    height: 158,
    borderRadius: 79,
    borderWidth: 2,
  },
  spinRing: {
    position: 'absolute',
    width: 174,
    height: 174,
    borderRadius: 87,
    borderWidth: 2.5,
  },
  halo: {
    width: 154,
    height: 154,
    borderRadius: 77,
    alignItems: 'center',
    justifyContent: 'center',
  },
  core: {
    width: 118,
    height: 118,
    borderRadius: 59,
    backgroundColor: '#050B16',
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#38BDF8',
    shadowOpacity: 0.65,
    shadowRadius: 24,
    elevation: 14,
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 44,
  },
  waveBar: {
    width: 5,
    borderRadius: 3,
  },
  caption: { fontSize: 14, fontWeight: '700', letterSpacing: 0.5 },
});
