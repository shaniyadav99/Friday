import * as Speech from 'expo-speech';

/** Read text aloud. Stops anything already playing first. */
export async function speak(text: string) {
  await Speech.stop();
  const clean = text.replace(/[*_#`>]/g, '').trim();
  if (!clean) return;
  Speech.speak(clean, { rate: 1.0, pitch: 1.0 });
}

export async function stopSpeaking() {
  await Speech.stop();
}
