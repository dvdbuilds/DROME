/**
 * DROME design tokens — Syne display, DM Mono labels.
 */
export const palette = {
  light: {
    background: '#FFFFFF',
    surface: '#F7F7F7',
    text: '#0A0A0A',
    textMuted: '#6B6B6B',
    border: '#E8E8E8',
    accent: '#0A0A0A',
    urgent: '#C0392B',
  },
  dark: {
    background: '#0A0A0A',
    surface: '#141414',
    text: '#F0F0F0',
    textMuted: '#8A8A8A',
    border: '#2A2A2A',
    accent: '#4A90E2',
    urgent: '#E74C3C',
  },
} as const;

export const Colors = palette;

export const fonts = {
  display: 'Syne_700Bold',
  displayExtra: 'Syne_800ExtraBold',
  mono: 'DMMono_400Regular',
  monoMedium: 'DMMono_500Medium',
} as const;
