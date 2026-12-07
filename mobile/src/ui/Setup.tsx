import * as Linking from 'expo-linking';
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { cleanHost } from '../api';
import { availability } from '../keystore';
import { session, View as V } from '../session';
import { c, radius } from '../theme';
import { Mark } from './icons';
import { Button, Muted, Note, s } from './kit';

/** `zephyr://enrol?host=NAME.ts.net&code=ABCD-1234` fills the form. */
export function parseEnrolLink(url: string | null): { host?: string; code?: string } {
  if (!url || !url.startsWith('zephyr://')) return {};
  const q = url.split('?')[1] || '';
  const get = (k: string) => {
    const m = q.split('&').find((p) => p.startsWith(k + '='));
    return m ? decodeURIComponent(m.slice(k.length + 1)) : undefined;
  };
  return { host: get('host'), code: get('code') };
}

export function Setup({ v }: { v: V }) {
  const [host, setHost] = useState(v.host);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  useEffect(() => {
    const apply = (url: string | null) => {
      const p = parseEnrolLink(url);
      if (p.host) setHost(cleanHost(p.host));
      if (p.code) setCode(p.code);
    };
    Linking.getInitialURL().then(apply).catch(() => null);
    const sub = Linking.addEventListener('url', (e) => apply(e.url));
    return () => sub.remove();
  }, []);
  const lock = availability();
  const step = (n: number, text: string) => (
    <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
      <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: c.raised, justifyContent: 'center', alignItems: 'center' }}>
        <Text style={{ color: c.accent, fontWeight: '700' }}>{n}</Text>
      </View>
      <Text style={[s.text, { flex: 1 }]}>{text}</Text>
    </View>
  );
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 12 }} keyboardShouldPersistTaps="handled">
      <View style={{ marginTop: 24, gap: 12 }}>
        <Mark size={48} />
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 28, fontWeight: '600' }}>zephyr</Text>
        <Muted style={{ fontSize: 15, lineHeight: 22 }}>Add this phone as a passkey. The key is made in this phone's secure hardware and asks for your fingerprint, face or screen lock each time it signs.</Muted>
      </View>
      <View style={{ backgroundColor: c.panel, borderRadius: radius.card, padding: 16, gap: 12 }}>
        {step(1, 'In zephyr chat run /web enrol phone')}
        {step(2, 'Type the address and code below')}
        {step(3, 'Confirm with your fingerprint or face')}
      </View>
      {lock !== 'ready' && <Note>{lock === 'none_enrolled' ? 'Set a passcode or screen lock in this phone\'s settings first; the passkey needs one.' : 'This phone cannot verify you with a fingerprint, face or screen lock.'}</Note>}
      <Text style={s.h}>Address of your zephyr</Text>
      <TextInput accessibilityLabel="zephyr address" style={s.input} value={host} onChangeText={setHost} placeholder="e.g. zephyr.your-tailnet.ts.net" placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      <Text style={s.h}>One-time code</Text>
      <TextInput accessibilityLabel="enrolment code" style={s.input} value={code} onChangeText={setCode} placeholder="e.g. ABCD-1234" placeholderTextColor={c.muted} autoCapitalize="characters" autoCorrect={false} />
      <Text style={s.h}>Name for this phone (optional)</Text>
      <TextInput accessibilityLabel="device name" style={s.input} value={name} onChangeText={setName} placeholder="e.g. phone" placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} />
      <Note>{v.note}</Note>
      {/code/.test(v.note) && <Muted>A code works once and expires: run /web enrol phone in zephyr chat for a new one.</Muted>}
      <View style={{ marginTop: 8 }}>
        <Button primary title={v.busy ? 'Adding…' : 'Add this phone'} disabled={v.busy || lock === 'none'} onPress={() => void session.enrol(host, code, name)} />
      </View>
      <Muted style={{ textAlign: 'center' }}>Your phone must be connected to your tailnet in the Tailscale app.</Muted>
    </ScrollView>
  );
}

export function SignIn({ v }: { v: V }) {
  return (
    <View style={{ padding: 20, gap: 12, marginTop: 40 }}>
      <Mark size={48} />
      <Text accessibilityRole="header" style={{ color: c.text, fontSize: 28, fontWeight: '600' }}>zephyr</Text>
      <Muted>{v.host}</Muted>
      <Muted style={{ fontSize: 15 }}>Your session ended. Sign in with this phone's passkey.</Muted>
      <Note>{v.note}</Note>
      <Button primary title={v.busy ? 'Signing in…' : 'Sign in'} disabled={v.busy} onPress={() => void session.signIn()} />
      <Button title="Use another address or code" onPress={() => void session.forget()} />
    </View>
  );
}
