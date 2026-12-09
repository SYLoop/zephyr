import * as Linking from 'expo-linking';
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { checkHost, cleanHost, sentence } from '../api';
import { availability } from '../keystore';
import { session, View as V } from '../session';
import { c, font, mono, radius, space, type } from '../theme';
import { Mark } from './icons';
import { announce } from './announce';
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

// Setup and sign-in share the column: 24 in, at most 480 wide and centred (tablets, the web).
const column = { paddingHorizontal: space.xxl, width: '100%', maxWidth: 480, alignSelf: 'center' } as const;

/** The brand block: the mark beside the wordmark, then a muted line or two. */
function Brand({ children }: { children: React.ReactNode }) {
  return (
    <View style={{ marginBottom: space.xxl }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <Mark size={40} />
        <Text accessibilityRole="header" style={[type.display, { color: c.strong }]}>zephyr</Text>
      </View>
      <View style={{ marginTop: space.md, gap: space.xs }}>{children}</View>
    </View>
  );
}
const Lead = ({ children }: { children: React.ReactNode }) => <Text style={[type.body, { color: c.muted }]}>{children}</Text>;
// A command takes its own line under the step's text, so it is never clipped by the panel; it wraps only at its spaces.
const Step = ({ n, children, cmd }: { n: number; children: React.ReactNode; cmd?: string }) => (
  <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center', minHeight: 52, paddingVertical: space.md, paddingHorizontal: space.lg }}>
    <View style={{ width: 28, height: 28, borderRadius: radius.pill, backgroundColor: c.accentSoft, justifyContent: 'center', alignItems: 'center' }}>
      <Text style={[type.small, font('600'), { color: c.accent }]}>{n}</Text>
    </View>
    <View style={{ flex: 1, gap: space.xs }}>
      <Text style={[type.row, { color: c.text }]}>{children}</Text>
      {cmd && <Text selectable style={{ alignSelf: 'flex-start', fontFamily: mono, fontSize: 15, lineHeight: 22, color: c.strong, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 4, paddingHorizontal: 6 }}>{cmd}</Text>}
    </View>
  </View>
);

type Field = 'host' | 'code';
/** Which field a daemon or network error is about: an unreachable host to the address, a refused code to the code. */
const fieldOf = (note: string): Field | null =>
  /^can't reach|fetch|network|resolve|timed? ?out|isn't zephyr|zephyr running/i.test(note) ? 'host' : /code/i.test(note) ? 'code' : null;

export function Setup({ v }: { v: V }) {
  const [host, setHost] = useState(v.host);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  // The form's own checks, per field; and the daemon's last note once the owner has edited past it.
  const [mine, setMine] = useState<Partial<Record<Field, string>>>({});
  const [past, setPast] = useState('');
  const apply = (url: string | null) => {
    const p = parseEnrolLink(url);
    if (p.host) setHost(cleanHost(p.host));
    if (p.code) setCode(p.code);
    return !!p.host;
  };
  useEffect(() => {
    Linking.getInitialURL().then(apply).catch(() => null);
    const sub = Linking.addEventListener('url', (e) => apply(e.url));
    return () => sub.remove();
  }, []);
  const lock = availability();
  // The button follows the fields; only while the keyboard is up (native) is it pinned above it, so it stays in reach.
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const up = Keyboard.addListener('keyboardDidShow', () => setPinned(true));
    const down = Keyboard.addListener('keyboardDidHide', () => setPinned(false));
    return () => { up.remove(); down.remove(); };
  }, []);
  const note = v.note === past ? '' : sentence(v.note);
  const at = note ? fieldOf(note) : null;
  const err = { host: mine.host || (at === 'host' ? note : undefined), code: mine.code || (at === 'code' ? note : undefined) };
  const general = at ? '' : note;
  const shown = err.host || err.code || general;
  useEffect(() => announce(shown), [shown]);
  // Web: a refused field takes the keyboard once the attempt ends (found by its label, as SignIn's button is).
  const busy = useRef(v.busy);
  // The keyboard's Next moves on to the next field instead of only closing the keyboard.
  const codeIn = useRef<TextInput>(null);
  const nameIn = useRef<TextInput>(null);
  const focusErr = (e: Partial<Record<Field, string>>) => {
    const f = e.host ? 'Address of your zephyr' : e.code ? 'One-time code' : null;
    if (Platform.OS === 'web' && f) document.querySelector<HTMLElement>(`[aria-label="${f}"]`)?.focus();
  };
  useEffect(() => {
    if (busy.current && !v.busy) focusErr(err);
    busy.current = v.busy;
  });
  // Editing a field clears what was said about it.
  const edit = (f: Field, set: (t: string) => void) => (t: string) => {
    if (!(f === 'host' && t.startsWith('zephyr://') && apply(t.trim()))) set(t);
    setMine((m) => ({ ...m, [f]: undefined }));
    if (at === f) setPast(v.note);
  };
  const go = () => {
    const found = { host: checkHost(host) ?? undefined, code: code.trim() ? undefined : 'Enter the code from zephyr.' };
    setMine(found);
    if (found.host || found.code) { focusErr(found); return setPast(v.note); }
    setPast('');
    void session.enrol(host, code, name);
  };
  const footer = (
    <View style={{ paddingTop: space.md, paddingBottom: pinned ? space.lg : 0, gap: space.md }}>
      {lock !== 'ready' && <Note style={{ marginVertical: 0 }}>{lock === 'none_enrolled' ? 'Set a passcode or screen lock in this phone\'s settings first; the passkey needs one.' : 'This phone cannot verify you with a fingerprint, face or screen lock.'}</Note>}
      <Note style={{ marginVertical: 0 }}>{general}</Note>
      <Button primary title={v.busy ? 'Adding…' : 'Add this phone'} label="Add this phone" disabled={v.busy || lock === 'none'} onPress={go} />
    </View>
  );
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[column, { paddingTop: space.x3, paddingBottom: space.xxl }]} keyboardShouldPersistTaps="handled">
        <Brand>
          <Lead>Add this phone as a passkey.</Lead>
        </Brand>
        <Group>
          <Step n={1} cmd="/web enrol phone">In zephyr chat, run</Step>
          <Step n={2}>Type the address and code below</Step>
          <Step n={3}>Confirm with your fingerprint or face</Step>
        </Group>
        <View style={{ marginTop: space.xxl, gap: space.lg }}>
          <TextField label="Address of your zephyr" accessibilityLabel="Address of your zephyr" value={host} onChangeText={edit('host', setHost)}
            placeholder="e.g. zephyr.your-tailnet.ts.net" autoCapitalize="none" autoCorrect={false} keyboardType="url" textContentType="URL"
            error={err.host} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => codeIn.current?.focus()} />
          <TextField ref={codeIn} label="One-time code" accessibilityLabel="One-time code" value={code} onChangeText={edit('code', setCode)}
            placeholder="e.g. ABCD-1234" autoCapitalize="characters" autoCorrect={false} textContentType="oneTimeCode"
            error={err.code} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => nameIn.current?.focus()}
            helper={at === 'code' ? 'A code works once and expires: run /web enrol phone in zephyr chat for a new one.' : undefined} />
          <TextField ref={nameIn} label="Name for this phone (optional)" accessibilityLabel="Name for this phone (optional)" value={name} onChangeText={setName}
            placeholder="e.g. phone" autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={go} />
        </View>
        <Muted style={{ marginTop: space.lg, marginLeft: 4 }}>Your phone must be on your tailnet in the Tailscale app.</Muted>
        {!pinned && footer}
      </ScrollView>
      {/* Pinned: the button is on screen whatever the form's length, and rides above the keyboard. */}
      {pinned && <View style={column}>{footer}</View>}
    </KeyboardAvoidingView>
  );
}

export function SignIn({ v }: { v: V }) {
  useEffect(() => announce(v.note), [v.note]);
  // The one thing to do here: the keyboard starts on it (web; Button takes no ref).
  useEffect(() => {
    if (Platform.OS === 'web') document.querySelector<HTMLElement>('[aria-label="Sign in"]')?.focus();
  }, []);
  return (
    // The block sits in the middle of the screen, a little above centre.
    <ScrollView contentContainerStyle={[column, { flexGrow: 1, justifyContent: 'center', paddingTop: space.x3, paddingBottom: space.x5 * 2 }]}>
      <Brand>
        <Lead>Your session ended. Sign in with this phone's passkey.</Lead>
        <Text style={[type.small, { color: c.muted }]} numberOfLines={1}>{v.host}</Text>
      </Brand>
      <Note style={{ marginTop: 0, marginBottom: space.md }}>{sentence(v.note)}</Note>
      <View style={{ gap: space.md }}>
        <Button primary title={v.busy ? 'Signing in…' : 'Sign in'} label="Sign in" disabled={v.busy} onPress={() => void session.signIn()} />
        <Button variant="ghost" title="Use another address or code" onPress={() => void session.forget()} />
      </View>
    </ScrollView>
  );
}
