import {
  DMMono_400Regular,
  DMMono_500Medium,
} from '@expo-google-fonts/dm-mono';
import { Feather } from '@expo/vector-icons';
import { Syne_700Bold, Syne_800ExtraBold } from '@expo-google-fonts/syne';
import { Tabs, useRouter } from 'expo-router';
import { useFonts } from 'expo-font';
import { ActivityIndicator, Platform, View } from 'react-native';

import { useTheme } from '@/hooks/use-theme';

const NAV = {
  bg: '#070A10',
  border: 'rgba(255, 255, 255, 0.10)',
  active: '#4E8BFF',
  inactive: 'rgba(244, 247, 255, 0.44)',
  text: '#F4F7FF',
};

const TAB_ICONS = {
  index: 'home',
  insights: 'bar-chart-2',
  rhythms: 'activity',
  profile: 'user',
};
const TYPE = {
  sans: Platform.select({ ios: 'System', android: 'sans-serif', default: 'Arial' }),
};

export default function AppTabLayout() {
  const router = useRouter();
  const { colors } = useTheme();
  const [loaded] = useFonts({
    Syne_700Bold,
    Syne_800ExtraBold,
    DMMono_400Regular,
    DMMono_500Medium,
  });

  if (!loaded) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  return (
    <Tabs
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarStyle: {
          position: 'absolute',
          left: 20,
          right: 20,
          bottom: 10,
          backgroundColor: 'rgba(7, 10, 16, 0.92)',
          borderTopColor: NAV.border,
          borderTopWidth: 1,
          borderColor: NAV.border,
          borderWidth: 1,
          height: 70,
          paddingBottom: 10,
          paddingTop: 8,
          borderRadius: 22,
          shadowColor: NAV.active,
          shadowOpacity: 0.18,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: -4 },
        },
        tabBarActiveTintColor: NAV.active,
        tabBarInactiveTintColor: NAV.inactive,
        tabBarLabelStyle: {
          fontFamily: TYPE.sans,
          fontSize: 8,
          fontWeight: '400',
          letterSpacing: 0,
        },
        tabBarLabel:
          route.name === 'breakdown'
            ? () => null
            : undefined,
        tabBarIcon: ({ color, focused, size }) => (
          route.name === 'breakdown' ? (
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: 'center',
                justifyContent: 'center',
                marginTop: -12,
                backgroundColor: 'rgba(8, 15, 28, 0.96)',
                borderWidth: 1,
                borderColor: 'rgba(78, 139, 255, 0.44)',
                shadowColor: NAV.active,
                shadowOpacity: 0.7,
                shadowRadius: 16,
                shadowOffset: { width: 0, height: 0 },
              }}>
              <Feather name="plus" size={23} color={NAV.active} />
            </View>
          ) : (
            <Feather
              name={TAB_ICONS[route.name] ?? 'circle'}
              size={focused ? size + 1 : size}
              color={color}
              style={
                focused
                  ? {
                      textShadowColor: NAV.active,
                      textShadowRadius: 14,
                      textShadowOffset: { width: 0, height: 0 },
                    }
                  : null
              }
            />
          )
        ),
      })}>
      <Tabs.Screen name="index" options={{ title: 'Today' }} />
      <Tabs.Screen name="insights" options={{ title: 'Insights' }} />
      <Tabs.Screen
        name="breakdown"
        options={{ title: '' }}
        listeners={{
          tabPress: (event) => {
            event.preventDefault();
            router.push('/input');
          },
        }}
      />
      <Tabs.Screen name="rhythms" options={{ title: 'Rhythms' }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
      <Tabs.Screen name="brain-dump" options={{ href: null }} />
    </Tabs>
  );
}
