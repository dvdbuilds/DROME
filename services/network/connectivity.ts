import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';

export type ConnectivityListener = (state: NetInfoState) => void;

export function subscribeToConnectivity(listener: ConnectivityListener) {
  return NetInfo.addEventListener(listener);
}

export async function getConnectivityState() {
  return NetInfo.fetch();
}

export function isOnline(state: NetInfoState): boolean {
  return state.isConnected === true && state.isInternetReachable !== false;
}
