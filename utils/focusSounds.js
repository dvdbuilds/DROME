import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

export const FOCUS_SOUND_OPTIONS = [
  {
    value: 'none',
    label: 'None',
    subtext: 'Silent lock-in.',
  },
  {
    value: 'brown_noise',
    label: 'Brown noise',
    subtext: 'Deep steady noise.',
  },
  {
    value: 'rain',
    label: 'Rain',
    subtext: 'Soft rain ambience.',
  },
  {
    value: 'coffee_shop',
    label: 'Coffee shop',
    subtext: 'Café background noise.',
  },
  {
    value: 'cafe',
    label: 'Café',
    subtext: 'Warm room ambience.',
  },
  {
    value: 'own_music',
    label: 'Use your own music',
    subtext: 'Start your music app, then come back.',
  },
];

const SOUND_SOURCES = {
  brown_noise: require('../assets/sounds/brown-noise.mp3'),
  rain: require('../assets/sounds/rain.mp3'),
  coffee_shop: require('../assets/sounds/coffee-shop.mp3'),
  cafe: require('../assets/sounds/cafe.mp3'),
};

let currentPlayer = null;
let currentSoundChoice = 'none';
let switchToken = 0;

function normalizeSoundChoice(soundChoice) {
  return FOCUS_SOUND_OPTIONS.some((option) => option.value === soundChoice) ? soundChoice : 'none';
}

export function getFocusSoundLabel(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  return FOCUS_SOUND_OPTIONS.find((option) => option.value === choice)?.label ?? 'None';
}

export function getFocusSoundSubtext(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  return FOCUS_SOUND_OPTIONS.find((option) => option.value === choice)?.subtext ?? 'Silent lock-in.';
}

export async function stopFocusSound() {
  const player = currentPlayer;
  currentPlayer = null;
  currentSoundChoice = 'none';
  if (!player) return { ok: true };
  try {
    player.pause();
    player.remove();
    return { ok: true };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] stop failed', error?.message ?? error);
    return { ok: false, error };
  }
}

export async function playFocusSound(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  if (choice === 'none' || choice === 'own_music') {
    await stopFocusSound();
    currentSoundChoice = choice;
    return { ok: true, soundChoice: choice };
  }

  const source = SOUND_SOURCES[choice];
  if (!source) {
    await stopFocusSound();
    return { ok: false, soundChoice: choice, error: new Error('Missing focus sound asset.') };
  }

  await stopFocusSound();
  const token = ++switchToken;
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      interruptionMode: 'mixWithOthers',
      shouldPlayInBackground: false,
    });
    const player = createAudioPlayer(source, {
      keepAudioSessionActive: true,
      updateInterval: 1000,
    });
    player.loop = true;
    player.volume = 0.72;
    if (token !== switchToken) {
      player.remove();
      return { ok: false, soundChoice: choice, cancelled: true };
    }
    currentPlayer = player;
    currentSoundChoice = choice;
    player.play();
    return { ok: true, soundChoice: choice };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] play failed', { soundChoice: choice, message: error?.message });
    await stopFocusSound();
    return { ok: false, soundChoice: choice, error };
  }
}

export async function switchFocusSound(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  if (choice === currentSoundChoice && currentPlayer) return { ok: true, soundChoice: choice };
  return playFocusSound(choice);
}
