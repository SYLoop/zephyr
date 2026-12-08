import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

// The OS "reduce motion" setting; react-native-web maps it to prefers-reduced-motion.
export function useReducedMotion(): boolean {
  // Web: read it at once, so an overlay opening on mount never starts the full animation first.
  const [reduced, setReduced] = useState(() => Platform.OS === 'web' && typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((on) => live && setReduced(on));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      sub?.remove();
    };
  }, []);
  return reduced;
}
