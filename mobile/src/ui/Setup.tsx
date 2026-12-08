import * as Linking from 'expo-linking';
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import { cleanHost } from '../api';
import { availability } from '../keystore';
import { session, View as V } from '../session';
import { c, type } from '../theme';
import { Mark } from './icons';
import { Button, Group, Muted, Note, s } from './kit';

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
  const codeErr = /code/.test(v.note);
  const step = (n: number, text: string) => (
    <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16 }}>
      <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: c.raised, justifyContent: 'center', alignItems: 'center' }}>
        <Text style={{ color: c.accent, fontWeight: '600' }}>{n}</Text>
      </View>
      <Text style={[type.body, { color: c.text, flex: 1 }]}>{text}</Text>
    </View>
  );
  const label = (t: string) => <Text style={[type.caption, { color: c.muted, marginTop: 4, marginLeft: 16 }]}>{t}</Text>;
  return (
    <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 8 }} keyboardShouldPersistTaps="handled">
      <View style={{ marginTop: 16, marginBottom: 8, gap: 12 }}>
        <Mark size={64} />
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 30, fontWeight: '300', letterSpacing: -0.3 }}>zephyr</Text>
        <Text style={[type.body, { color: c.muted }]}>Add this phone as a passkey. The key is made in this phone's secure hardware and asks for your fingerprint, face or screen lock each time it signs.</Text>
      </View>
      <Group>
        {step(1, 'In zephyr chat run /web enrol phone')}
        {step(2, 'Type the address and code below')}
        {step(3, 'Confirm with your fingerprint or face')}
      </Group>
      {lock !== 'ready' && <Note>{lock === 'none_enrolled' ? 'Set a passcode or screen lock in this phone\'s settings first; the passkey needs one.' : 'This phone cannot verify you with a fingerprint, face or screen lock.'}</Note>}
      <View style={{ height: 8 }} />
      {label('Address of your zephyr')}
      <TextInput accessibilityLabel="zephyr address" style={s.input} value={host} onChangeText={setHost} placeholder="e.g. zephyr.your-tailnet.ts.net" placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      {label('One-time code')}
      <TextInput accessibilityLabel="enrolment code" style={[s.input, codeErr && { borderWidth: 1, borderColor: c.warn }]} value={code} onChangeText={setCode} placeholder="e.g. ABCD-1234" placeholderTextColor={c.muted} autoCapitalize="characters" autoCorrect={false} />
      {codeErr && <Note style={{ marginLeft: 16 }}>{v.note}</Note>}
      {codeErr && <Muted style={{ marginLeft: 16 }}>A code works once and expires: run /web enrol phone in zephyr chat for a new one.</Muted>}
      {label('Name for this phone (optional)')}
      <TextInput accessibilityLabel="device name" style={s.input} value={name} onChangeText={setName} placeholder="e.g. phone" placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} />
      {!codeErr && <Note>{v.note}</Note>}
      <View style={{ marginTop: 8 }}>
        <Button primary title={v.busy ? 'Adding…' : 'Add this phone'} disabled={v.busy || lock === 'none'} onPress={() => void session.enrol(host, code, name)} />
      </View>
      <Muted style={{ textAlign: 'center', marginTop: 4 }}>Your phone must be connected to your tailnet in the Tailscale app.</Muted>
    </ScrollView>
  );
}

export function SignIn({ v }: { v: V }) {
  return (
    <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 40, gap: 12 }}>
      <View style={{ marginTop: 16, marginBottom: 8, gap: 12 }}>
        <Mark size={64} />
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 30, fontWeight: '300', letterSpacing: -0.3 }}>zephyr</Text>
        <Text style={[type.body, { color: c.muted }]}>{v.host}</Text>
        <Text style={[type.body, { color: c.muted }]}>Your session ended. Sign in with this phone's passkey.</Text>
      </View>
      <Note>{v.note}</Note>
      <Button primary title={v.busy ? 'Signing in…' : 'Sign in'} disabled={v.busy} onPress={() => void session.signIn()} />
      <Button title="Use another address or code" onPress={() => void session.forget()} />
    </ScrollView>
  );
}
