import { useColorScheme } from '@/hooks/use-color-scheme';
import { palette } from '@/constants/theme';

export function useTheme() {
  const scheme = useColorScheme();
  const mode = scheme === 'dark' ? 'dark' : 'light';
  return { mode, colors: palette[mode], isDark: mode === 'dark' };
}
