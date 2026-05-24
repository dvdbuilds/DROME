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
let playbackState = 'stopped';
let switchToken = 0;

function normalizeSoundChoice(soundChoice) {
  return FOCUS_SOUND_OPTIONS.some((option) => option.value === soundChoice) ? soundChoice : 'none';
}

export function isLocalFocusSound(soundChoice) {
  return Boolean(SOUND_SOURCES[normalizeSoundChoice(soundChoice)]);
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
  playbackState = 'stopped';
  if (!player) return { ok: true, playbackState };
  try {
    player.pause();
    player.remove();
    return { ok: true, playbackState };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] stop failed', error?.message ?? error);
    playbackState = 'unavailable';
    return { ok: false, playbackState, error };
  }
}

export async function playFocusSound(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  if (choice === 'none' || choice === 'own_music') {
    await stopFocusSound();
    currentSoundChoice = choice;
    playbackState = 'stopped';
    return { ok: true, soundChoice: choice, playbackState };
  }

  const source = SOUND_SOURCES[choice];
  if (!source) {
    await stopFocusSound();
    playbackState = 'unavailable';
    return { ok: false, soundChoice: choice, playbackState, error: new Error('Missing focus sound asset.') };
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
      playbackState = 'stopped';
      return { ok: false, soundChoice: choice, playbackState, cancelled: true };
    }
    currentPlayer = player;
    currentSoundChoice = choice;
    player.play();
    playbackState = 'playing';
    return { ok: true, soundChoice: choice, playbackState };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] play failed', { soundChoice: choice, message: error?.message });
    await stopFocusSound();
    playbackState = 'unavailable';
    return { ok: false, soundChoice: choice, playbackState, error };
  }
}

export async function switchFocusSound(soundChoice) {
  const choice = normalizeSoundChoice(soundChoice);
  if (choice === currentSoundChoice && currentPlayer) return { ok: true, soundChoice: choice, playbackState };
  return playFocusSound(choice);
}

export async function pauseFocusSound() {
  if (!currentPlayer) {
    playbackState = currentSoundChoice === 'none' || currentSoundChoice === 'own_music' ? 'stopped' : 'unavailable';
    return { ok: false, soundChoice: currentSoundChoice, playbackState };
  }
  try {
    currentPlayer.pause();
    playbackState = 'paused';
    return { ok: true, soundChoice: currentSoundChoice, playbackState };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] pause failed', error?.message ?? error);
    playbackState = 'unavailable';
    return { ok: false, soundChoice: currentSoundChoice, playbackState, error };
  }
}

export async function resumeFocusSound() {
  if (currentSoundChoice === 'none' || currentSoundChoice === 'own_music') {
    playbackState = 'stopped';
    return { ok: true, soundChoice: currentSoundChoice, playbackState };
  }
  if (!currentPlayer) {
    return playFocusSound(currentSoundChoice);
  }
  try {
    currentPlayer.play();
    playbackState = 'playing';
    return { ok: true, soundChoice: currentSoundChoice, playbackState };
  } catch (error) {
    if (__DEV__) console.warn('[focus-sounds] resume failed', error?.message ?? error);
    playbackState = 'unavailable';
    return { ok: false, soundChoice: currentSoundChoice, playbackState, error };
  }
}

export function isFocusSoundPlaying() {
  return playbackState === 'playing' && Boolean(currentPlayer);
}

export function getCurrentSoundChoice() {
  return currentSoundChoice;
}
