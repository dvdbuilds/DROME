import { Redirect } from 'expo-router';
import { ActivityIndicator, StyleSheet, useColorScheme, View } from 'react-native';

import { palette } from '@/constants/theme';
import { useAuth } from '@/utils/AuthContext';

export default function RootIndex() {
  const { user, isLoading } = useAuth();
  const scheme = useColorScheme();
  const bg = scheme === 'dark' ? palette.dark.background : palette.light.background;
  const accent = scheme === 'dark' ? palette.dark.accent : palette.light.accent;

  if (isLoading) {
    return (
      <View style={[styles.loading, { backgroundColor: bg }]}>
        <ActivityIndicator size="large" color={accent} />
      </View>
    );
  }

  return <Redirect href={user ? '/(app)' : '/(onboarding)'} />;
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
