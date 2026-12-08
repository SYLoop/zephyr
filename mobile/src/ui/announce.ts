import { AccessibilityInfo, Platform } from 'react-native';

/** Speak `text` to the screen reader on iOS, which has no live regions; Android and the web read
 *  a `Note` (live region, role alert) by themselves, so this does nothing there. */
export function announce(text: string | undefined) {
  if (text && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
}
