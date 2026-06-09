import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { palette } from '@/constants/theme';
import { useAuth } from '@/utils/AuthContext';
import { completeTask } from '@/utils/taskManager';
import { claimWidgetAction, saveWidgetSnapshot } from '@/utils/widgetSnapshot';

function getParam(value) {
  return Array.isArray(value) ? value[0] : value;
}

export default function WidgetActionRoute() {
  const params = useLocalSearchParams();
  const router = useRouter();
  const { isLoading, user } = useAuth();
  const action = getParam(params.action);
  const taskId = getParam(params.taskId);

  useEffect(() => {
    if (isLoading) return;

    let cancelled = false;

    async function handleWidgetRoute() {
      if (__DEV__) {
        console.log('[widget-action-route]', {
          action,
          hasTaskId: Boolean(taskId),
          hasUser: Boolean(user?.id),
        });
      }

      if (action === 'lock-in') {
        router.replace({
          pathname: '/flow-state',
          params: taskId ? { taskId } : {},
        });
        return;
      }

      if (action === 'complete' && taskId && user?.id && claimWidgetAction(action, taskId)) {
        try {
          if (__DEV__) {
            console.log('[widget-action-route] completion attempted', { hasTaskId: true });
          }
          await completeTask(taskId, user.id);
          await saveWidgetSnapshot({
            taskId: null,
            taskTitle: null,
            dueText: null,
            doneToday: 0,
            targetToday: 0,
            progressPercent: 0,
          });
          if (__DEV__) {
            console.log('[widget-action-route] completion success');
          }
        } catch (error) {
          if (__DEV__) {
            console.warn('[widget-action-route] completion failed:', error?.message ?? error);
          }
        }
      } else if (__DEV__ && action === 'complete' && taskId) {
        console.log('[widget-action-route] duplicate or unavailable completion skipped', {
          hasUser: Boolean(user?.id),
        });
      }

      if (!cancelled) {
        router.replace('/(app)');
      }
    }

    void handleWidgetRoute();

    return () => {
      cancelled = true;
    };
  }, [action, isLoading, router, taskId, user?.id]);

  return (
    <View style={styles.loading}>
      <ActivityIndicator color={palette.dark.accent} />
    </View>
  );
}

const styles = StyleSheet.create({
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.dark.background,
  },
});
