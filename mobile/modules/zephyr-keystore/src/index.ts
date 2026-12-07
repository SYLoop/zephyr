import { requireNativeModule } from 'expo-modules-core';

type Native = {
  availability(): 'ready' | 'none_enrolled' | 'none';
  hasKey(alias: string): boolean;
  deleteKey(alias: string): void;
  createKey(alias: string): Promise<{ x: string; y: string }>;
  sign(alias: string, dataB64Url: string, title: string): Promise<string>;
};

export default requireNativeModule<Native>('ZephyrKeystore');
