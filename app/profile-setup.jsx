import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trackEvent } from '@/utils/analytics';
import { getOrCreateUserProfile, getSuggestedDisplayName, isValidDisplayName, updateUserProfile } from '@/utils/profile';
import { useAuth } from '@/utils/AuthContext';

const UI = {
  bg: '#030508',
  panel: 'rgba(16, 22, 32, 0.92)',
  panelSoft: 'rgba(255, 255, 255, 0.045)',
  border: 'rgba(255, 255, 255, 0.12)',
  text: '#F4F7FF',
  muted: 'rgba(244, 247, 255, 0.62)',
  faint: 'rgba(244, 247, 255, 0.38)',
  blue: '#86B7FF',
  cta: '#EDF4FF',
};

export default function ProfileSetupScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams();
  const { user } = useAuth();
  const returnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const [displayName, setDisplayName] = useState('');
  const [message, setMessage] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  function goBackSafely() {
    if (typeof router.canGoBack === 'function' && router.canGoBack()) {
      router.back();
    } else {
      router.replace(returnTo || '/(app)');
    }
  }

  useEffect(() => {
    let mounted = true;
    trackEvent('profile_setup_viewed', { source: returnTo === '/circle' ? 'circle' : 'direct' });
    async function loadProfile() {
      try {
        const profile = await getOrCreateUserProfile();
        if (!mounted) return;
        setDisplayName(profile?.display_name ?? getSuggestedDisplayName(user));
      } catch {
        if (mounted) setMessage('Could not load your DROME name right now.');
      } finally {
        if (mounted) setIsLoading(false);
      }
    }
    void loadProfile();
    return () => {
      mounted = false;
    };
  }, [returnTo, user]);

  async function saveName() {
    if (isSaving) return;
    const cleaned = displayName.replace(/\s+/g, ' ').trim();
    if (!isValidDisplayName(cleaned)) {
      setMessage('Use 2-24 characters.');
      return;
    }
    setIsSaving(true);
    setMessage(null);
    try {
      await updateUserProfile({ displayName: cleaned });
      router.replace(returnTo || '/(app)');
    } catch {
      setMessage('Could not save your DROME name right now.');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 28, paddingBottom: insets.bottom + 34 }]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}>
      <View style={styles.headerRow}>
        <Pressable style={styles.iconButton} onPress={goBackSafely}>
          <Feather name="arrow-left" size={18} color={UI.text} />
        </Pressable>
        {isLoading || isSaving ? <ActivityIndicator color={UI.blue} /> : null}
      </View>

      <Text style={styles.kicker}>DROME name</Text>
      <Text style={styles.title}>What should people call you?</Text>
      <Text style={styles.subtitle}>This is shown in shared lock-in rooms.</Text>

      <TextInput
        value={displayName}
        onChangeText={(value) => {
          setDisplayName(value.slice(0, 32));
          setMessage(null);
        }}
        placeholder="Your DROME name"
        placeholderTextColor={UI.faint}
        style={styles.input}
        editable={!isLoading && !isSaving}
      />

      {message ? <Text style={styles.message}>{message}</Text> : null}

      <Pressable style={[styles.primaryButton, (isLoading || isSaving) && styles.buttonDisabled]} onPress={saveName} disabled={isLoading || isSaving}>
        <Text style={styles.primaryText}>Continue</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  content: {
    paddingHorizontal: 22,
  },
  headerRow: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 22,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: UI.panelSoft,
    borderWidth: 1,
    borderColor: UI.border,
  },
  kicker: {
    color: UI.faint,
    fontSize: 11,
    textTransform: 'uppercase',
    letterSpacing: 1.4,
    marginBottom: 14,
  },
  title: {
    color: UI.text,
    fontSize: 30,
    fontWeight: '700',
    marginBottom: 10,
  },
  subtitle: {
    color: UI.muted,
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 24,
  },
  input: {
    minHeight: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: UI.border,
    backgroundColor: UI.panel,
    color: UI.text,
    fontSize: 16,
    paddingHorizontal: 15,
  },
  message: {
    color: UI.blue,
    fontSize: 13,
    lineHeight: 18,
    marginTop: 14,
  },
  primaryButton: {
    minHeight: 52,
    borderRadius: 16,
    backgroundColor: UI.cta,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 22,
  },
  buttonDisabled: {
    opacity: 0.62,
  },
  primaryText: {
    color: '#08111F',
    fontSize: 14,
    fontWeight: '800',
  },
});
