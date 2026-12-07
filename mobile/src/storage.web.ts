// Web build only (the UI test): localStorage stands in for the secure store.
export const load = async (key: string): Promise<string | null> => localStorage.getItem(key);
export const save = async (key: string, value: string): Promise<void> => localStorage.setItem(key, value);
export const remove = async (key: string): Promise<void> => localStorage.removeItem(key);
