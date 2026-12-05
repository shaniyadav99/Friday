import { useColorScheme } from 'react-native';

const dark = {
  bg: '#060A13',
  surface: '#0E1626',
  surfaceAlt: '#152036',
  text: '#F1F5F9',
  muted: '#94A3B8',
  border: '#1E293B',
  accent: '#38BDF8',
  userBubble: '#2563EB',
  danger: '#FB7185',
};

const light: typeof dark = {
  bg: '#EEF4FF',
  surface: '#FFFFFF',
  surfaceAlt: '#E0ECFF',
  text: '#0F172A',
  muted: '#475569',
  border: '#CBD5E1',
  accent: '#0284C7',
  userBubble: '#2563EB',
  danger: '#E11D48',
};

export type Theme = typeof dark;

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? light : dark;
}
