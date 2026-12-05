import * as Speech from 'expo-speech';
import FridayNotifications from '../../modules/friday-notifications';

/** Read text aloud via native FridaySpeaker (tracks TTS state so wake mic never echoes). */
export async function speak(text: string) {
  const clean = text.replace(/[*_#`>]/g, '').trim();
  if (!clean) return;
  if (FridayNotifications) {
    FridayNotifications.stopSpeaking();
    FridayNotifications.speakText(clean);
    return;
  }
  await Speech.stop();
  Speech.speak(clean, { rate: 1.0, pitch: 1.0 });
}

export async function stopSpeaking() {
  if (FridayNotifications) {
    FridayNotifications.stopSpeaking();
    return;
  }
  await Speech.stop();
}
