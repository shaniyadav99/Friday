import { useColorScheme } from 'react-native';

const dark = {
  bg: '#0b0f17',
  surface: '#141a26',
  surfaceAlt: '#1c2433',
  text: '#e6edf7',
  muted: '#8a97ab',
  border: '#263044',
  accent: '#4fc3f7', // FRIDAY blue
  userBubble: '#1f6feb',
  danger: '#ff6b6b',
};

const light: typeof dark = {
  bg: '#f5f7fb',
  surface: '#ffffff',
  surfaceAlt: '#eef2f8',
  text: '#111827',
  muted: '#5b6576',
  border: '#d9dfe9',
  accent: '#0288d1',
  userBubble: '#1f6feb',
  danger: '#d32f2f',
};

export type Theme = typeof dark;

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? light : dark;
}
