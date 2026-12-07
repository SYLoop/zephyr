import * as SecureStore from 'expo-secure-store';

// Keychain-backed (Android Keystore-encrypted SharedPreferences) key/value store.
export const load = async (key: string): Promise<string | null> => SecureStore.getItemAsync(key);
export const save = async (key: string, value: string): Promise<void> => SecureStore.setItemAsync(key, value);
export const remove = async (key: string): Promise<void> => SecureStore.deleteItemAsync(key);
