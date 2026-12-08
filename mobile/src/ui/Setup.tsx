import * as Linking from 'expo-linking';
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { cleanHost } from '../api';
import { availability } from '../keystore';
import { session, View as V } from '../session';
import { c, font, mono, radius, space, type } from '../theme';
import { Mark } from './icons';
import { Button, Group, Muted, Note, TextField } from './kit';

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

// Setup and sign-in share the page: 24 in, 32 from the top, at most 480 wide (tablets, the web).
const page = { paddingHorizontal: space.xxl, paddingTop: space.x3, paddingBottom: space.x4, width: '100%', maxWidth: 480, alignSelf: 'center' } as const;

/** The brand block: the mark, the wordmark, then a muted line or two. */
function Brand({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: space.xxl }}>
      <Mark size={48} />
      <Text accessibilityRole="header" style={[type.display, { color: c.strong, marginTop: space.lg }]}>zephyr</Text>
      <View style={{ marginTop: space.sm, gap: space.xs }}>{children}</View>
    </View>
  );
}
const Lead = ({ children }: { children: React.ReactNode }) => <Text style={[type.body, { color: c.muted }]}>{children}</Text>;
const Cmd = ({ children }: { children: string }) => (
  // No-break spaces: the command wraps as one piece, never inside its chip.
  <Text style={{ fontFamily: mono, fontSize: 15, color: c.strong, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 4 }}>{` ${children} `.replace(/ /g, '\u00a0')}</Text>
);

const Step = ({ n, children }: { n: number; children: React.ReactNode }) => (
  <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center', minHeight: 56, paddingVertical: space.md, paddingHorizontal: space.lg }}>
    <View style={{ width: 28, height: 28, borderRadius: radius.pill, backgroundColor: c.accentSoft, justifyContent: 'center', alignItems: 'center' }}>
      <Text style={[type.small, font('600'), { color: c.accent }]}>{n}</Text>
    </View>
    <Text style={[type.row, { color: c.text, flex: 1 }]}>{children}</Text>
  </View>
);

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
  // Each error goes to the field it is about: a missing value to the empty one, a refused code
  // to the code, an unreachable host to the address; anything else above the button.
  const note = v.note;
  const missing = note.startsWith('enter the address');
  const at: 'host' | 'code' | null = !note ? null
    : missing ? (host.trim() ? 'code' : 'host')
    : /code/.test(note) ? 'code'
    : /fetch|network|reach|connect|resolve|timed? ?out/i.test(note) ? 'host' : null;
  const go = () => void session.enrol(host, code, name);
  return (
    <ScrollView contentContainerStyle={page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Brand>
        <Lead>Add this phone as a passkey. The key is made in this phone's secure hardware and asks for your fingerprint, face or screen lock each time it signs.</Lead>
      </Brand>
      <Group>
        <Step n={1}>In zephyr chat run <Cmd>/web enrol phone</Cmd></Step>
        <Step n={2}>Type the address and code below</Step>
        <Step n={3}>Confirm with your fingerprint or face</Step>
      </Group>
      <View style={{ marginTop: space.xxl, gap: space.lg }}>
        <TextField label="Address of your zephyr" accessibilityLabel="zephyr address" value={host} onChangeText={setHost}
          placeholder="e.g. zephyr.your-tailnet.ts.net" autoCapitalize="none" autoCorrect={false} keyboardType="url" textContentType="URL"
          error={at === 'host' ? note : undefined} returnKeyType="next" />
        <View style={{ gap: 6 }}>
          <TextField label="One-time code" accessibilityLabel="enrolment code" value={code} onChangeText={setCode}
            placeholder="e.g. ABCD-1234" autoCapitalize="characters" autoCorrect={false} textContentType="oneTimeCode"
            error={at === 'code' ? note : undefined} returnKeyType="next" />
          {at === 'code' && !missing && <Muted style={{ marginLeft: 4 }}>A code works once and expires: run /web enrol phone in zephyr chat for a new one.</Muted>}
        </View>
        <TextField label="Name for this phone (optional)" accessibilityLabel="device name" value={name} onChangeText={setName}
          placeholder="e.g. phone" autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={go} />
      </View>
      <View style={{ marginTop: space.xxl }}>
        {lock !== 'ready' && <Note style={{ marginTop: 0, marginBottom: space.md }}>{lock === 'none_enrolled' ? 'Set a passcode or screen lock in this phone\'s settings first; the passkey needs one.' : 'This phone cannot verify you with a fingerprint, face or screen lock.'}</Note>}
        {!at && <Note style={{ marginTop: 0, marginBottom: space.md }}>{note}</Note>}
        <Button primary title={v.busy ? 'Adding…' : 'Add this phone'} label="Add this phone" disabled={v.busy || lock === 'none'} onPress={go} />
        <Muted style={{ textAlign: 'center', marginTop: space.md }}>Your phone must be connected to your tailnet in the Tailscale app.</Muted>
      </View>
    </ScrollView>
  );
}

export function SignIn({ v }: { v: V }) {
  return (
    <ScrollView contentContainerStyle={page}>
      <Brand>
        <Lead>{v.host}</Lead>
        <Lead>Your session ended. Sign in with this phone's passkey.</Lead>
      </Brand>
      <Note style={{ marginTop: 0, marginBottom: space.md }}>{v.note}</Note>
      <View style={{ gap: space.md }}>
        <Button primary title={v.busy ? 'Signing in…' : 'Sign in'} label="Sign in" disabled={v.busy} onPress={() => void session.signIn()} />
        <Button variant="ghost" title="Use another address or code" onPress={() => void session.forget()} />
      </View>
    </ScrollView>
  );
}
