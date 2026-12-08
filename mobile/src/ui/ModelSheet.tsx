import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { clean } from '../markdown';
import { said } from '../api';
import { session } from '../session';
import { c, type } from '../theme';
import { Icon } from './icons';
import { useEscape } from './Menu';

type Account = { name: string | null; model: string | null; models: string[] };

/** A bottom sheet of each account's models; a tap sends `/model PROVIDER/MODEL` (applies after the current reply). */
export function ModelSheet({ open, current, onClose }: { open: boolean; current?: string; onClose: () => void }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [err, setErr] = useState('');
  const slide = useRef(new Animated.Value(0)).current;
  const { height } = useWindowDimensions();
  const bottom = useSafeAreaInsets().bottom;
  useEscape(open, onClose);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setAccounts(null);
    setErr('');
    slide.setValue(0);
    Animated.timing(slide, { toValue: 1, duration: 250, useNativeDriver: true }).start();
    session
      .rpc('zephyr.models')
      .then((r) => live && setAccounts(r?.accounts || []))
      .catch((e) => live && setErr(clean(said(e)) || 'could not load models'));
    return () => {
      live = false;
    };
  }, [open, slide]);
  const pick = (m: string) => {
    onClose();
    void session.send('/model ' + m);
  };
  return (
    <Modal transparent visible={open} animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: c.scrim, justifyContent: 'flex-end' }}>
        <Pressable accessibilityLabel="Close model sheet" onPress={onClose} style={{ flex: 1 }} />
        <Animated.View
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={{ maxHeight: height * 0.7, backgroundColor: c.panel, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: 24 + bottom, transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }) }] }}
        >
          <View style={{ alignSelf: 'center', width: 32, height: 4, borderRadius: 2, backgroundColor: c.line, marginTop: 12 }} />
          <Text accessibilityRole="header" style={[type.title, { color: c.text, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 8 }]}>Model</Text>
          <ScrollView>
            {!accounts && !err && <ActivityIndicator accessibilityLabel="loading models" color={c.muted} style={{ height: 48 }} />}
            {!!err && <Text style={[type.small, { color: c.muted, paddingHorizontal: 24, paddingVertical: 12 }]}>{err}</Text>}
            {accounts?.map((a, i) => (
              <View key={i}>
                {accounts.length > 1 && !!a.name && <Text style={[type.caption, { color: c.muted, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 4 }]}>{clean(a.name)}</Text>}
                {a.models.map((m) => {
                  const on = m === current;
                  return (
                    <Pressable
                      key={m}
                      accessibilityRole="radio"
                      accessibilityLabel={clean(m)}
                      accessibilityState={{ selected: on, checked: on }}
                      onPress={() => pick(m)}
                      style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, opacity: pressed ? 0.6 : 1 })}
                    >
                      <Text numberOfLines={1} style={{ flex: 1, color: c.text, fontSize: 16 }}>{clean(m)}</Text>
                      <View style={{ width: 24 }}>{on && <Icon name="check" size={22} color={c.accent} />}</View>
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
