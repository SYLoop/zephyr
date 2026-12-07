import { existsSync } from 'node:fs';
import { ExpoConfig } from 'expo/config';

// Android push needs a Firebase project: drop its google-services.json next to this file (README,
// "Enable push"). iOS push is APNs, sent by the daemon itself, and needs nothing in the build.
const google = existsSync(`${__dirname}/google-services.json`);

const config: ExpoConfig = {
  name: 'zephyr',
  slug: 'zephyr',
  version: '0.1.0',
  scheme: 'zephyr',
  orientation: 'portrait',
  icon: './assets/icon.png',
  backgroundColor: '#101418',
  ios: {
    bundleIdentifier: 'io.github.yansigit.zephyr',
    buildNumber: '1',
    supportsTablet: false,
    infoPlist: {
      NSFaceIDUsageDescription: 'zephyr signs your sign-ins and approvals with a key that needs Face ID or your passcode.',
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: 'io.github.yansigit.zephyr',
    versionCode: 1,
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#101418' },
    permissions: ['USE_BIOMETRIC', 'POST_NOTIFICATIONS', 'INTERNET'],
    // Backup would copy secure-store ciphertext whose Keystore key never moves: refuse it.
    allowBackup: false,
    ...(google ? { googleServicesFile: './google-services.json' } : {}),
    intentFilters: [{ action: 'VIEW', category: ['BROWSABLE', 'DEFAULT'], data: [{ scheme: 'zephyr' }] }],
  },
  web: { bundler: 'metro', output: 'single' },
  plugins: [
    'expo-secure-store',
    ['expo-notifications', { color: '#7cc4ff' }],
    ['expo-build-properties', { android: { compileSdkVersion: 35, targetSdkVersion: 35, minSdkVersion: 26 }, ios: { deploymentTarget: '15.1' } }],
  ],
  extra: { push: google },
};

export default config;
