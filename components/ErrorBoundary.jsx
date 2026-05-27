import { Component } from 'react';
import { DevSettings, Pressable, StyleSheet, Text, View } from 'react-native';

import { captureSafeException } from '@/services/monitoring/sentry';

export default class ErrorBoundary extends Component {
  state = {
    error: null,
    resetCount: 0,
  };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    captureSafeException(error, {
      componentStack: info?.componentStack,
      boundary: 'root',
    });

    if (__DEV__) {
      console.warn('[error-boundary] caught render error:', error?.message ?? error);
    }
  }

  restart = () => {
    if (__DEV__ && typeof DevSettings?.reload === 'function') {
      DevSettings.reload();
      return;
    }

    this.setState((state) => ({
      error: null,
      resetCount: state.resetCount + 1,
    }));
  };

  render() {
    if (this.state.error) {
      return (
        <View style={styles.root}>
          <View style={styles.card}>
            <Text style={styles.title}>Something went wrong.</Text>
            <Text style={styles.body}>DROME hit a rough edge. Your data should be safe.</Text>
            <Pressable style={styles.button} onPress={this.restart}>
              <Text style={styles.buttonText}>Restart app</Text>
            </Pressable>
            {!__DEV__ ? (
              <Text style={styles.helper}>If this stays stuck, close and reopen DROME.</Text>
            ) : null}
            {__DEV__ ? (
              <Text selectable style={styles.devText}>
                {String(this.state.error?.stack ?? this.state.error?.message ?? this.state.error)}
              </Text>
            ) : null}
          </View>
        </View>
      );
    }

    return <View style={styles.fill} key={this.state.resetCount}>{this.props.children}</View>;
  }
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#030508',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    padding: 20,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    backgroundColor: 'rgba(16,22,32,0.94)',
  },
  title: {
    color: '#F4F7FF',
    fontSize: 24,
    fontWeight: '700',
  },
  body: {
    marginTop: 10,
    color: 'rgba(244,247,255,0.68)',
    fontSize: 14,
    lineHeight: 21,
  },
  button: {
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 18,
    backgroundColor: '#EDF4FF',
  },
  buttonText: {
    color: '#08111F',
    fontSize: 14,
    fontWeight: '700',
  },
  helper: {
    marginTop: 12,
    color: 'rgba(244,247,255,0.52)',
    fontSize: 12,
    lineHeight: 17,
    textAlign: 'center',
  },
  devText: {
    marginTop: 14,
    color: 'rgba(244,247,255,0.52)',
    fontSize: 11,
    lineHeight: 16,
  },
});
