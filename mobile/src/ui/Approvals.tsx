import React, { useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Proposal, cardHash, firstLine, sheetParts, span } from '../card';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import * as Haptics from 'expo-haptics';
import { c, mono, radius, TARGET, type } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from './icons';
import { Button, Group, Heading, Muted, Note, Row, s } from './kit';

export const waiting = (list: Proposal[]) => list.filter((p) => p.status !== 'scheduled');

export const clock = (unix: number) => new Date(unix * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const title = (p: Proposal) => clean(p.class ? p.class + ' · ' + (p.summary || '') : firstLine(p.card));
const soon = (p: Proposal) => (p.expires_in_secs ?? 0) < 300;

function CardSheet({ p, onClose, onNext }: { p: Proposal; onClose: () => void; onNext: (n: Proposal) => void }) {
  // The hash and text are taken once on open: an open sheet is never rebuilt, it greys out instead.
  const shown = useRef({ hash: cardHash(p), parts: sheetParts(p) }).current;
  const [note, setNote] = useState('');
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(false);
  const [approved, setApproved] = useState(false);
  const v = session.getView();
  const now = v.proposals.find((x) => x.id === p.id);
  const changed = !now || cardHash(now) !== shown.hash;
  const dead = stale || changed;
  const left = p.status === 'scheduled' ? '' : ' · expires in ' + span(p.expires_in_secs ?? 0);
  const closeRef = useRef<View>(null);
  const act = async (verb: 'ok' | 'once' | 'no' | 'cancel') => {
    setBusy(true);
    setNote('');
    const r = await session.decide(p, verb);
    setBusy(false);
    if (r.ok) setStale(true);
    setDone(r.ok);
    if (Platform.OS !== 'web') void Haptics.notificationAsync(r.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => null);
    setApproved(r.ok && verb !== 'no' && verb !== 'cancel');
    setNote(r.text);
    (closeRef.current as unknown as HTMLElement | null)?.focus?.();
  };
  const off = busy || dead;
  const next = done ? waiting(session.getView().proposals).find((x) => x.id !== p.id) : undefined;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 8 }}>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: 20, fontWeight: '500', flex: 1 }}>{`#${p.id}${done ? ' · handled' : left}`}</Text>
          <Pressable ref={closeRef} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ width: TARGET, height: TARGET, borderRadius: TARGET / 2, backgroundColor: c.panel, justifyContent: 'center', alignItems: 'center' }}>
            <Icon name="close" size={22} />
          </Pressable>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }}>
          {p.class ? <Text style={[type.h2, { color: c.text }]}>{title(p)}</Text> : null}
          <View style={{ backgroundColor: c.panel, borderRadius: radius.card, padding: 16, opacity: dead ? 0.45 : 1 }}>
            <Text selectable accessibilityLabel={'card: ' + shown.parts.card} style={{ color: c.text, fontFamily: mono, fontSize: 14, lineHeight: 21 }}>{shown.parts.card}</Text>
          </View>
          {shown.parts.reason !== null && (
            <View>
              <Group>
                <Row title={reason ? 'Hide what the agent says' : 'What the agent says'} label={reason ? 'Hide what the agent says' : 'What the agent says'} onPress={() => setReason(!reason)} trailing={<Icon name={reason ? 'chevronDown' : 'chevronRight'} size={20} color={c.muted} />} />
              </Group>
              {reason && <Text selectable style={{ color: c.muted, marginTop: 12, marginHorizontal: 4, lineHeight: 21 }}>{shown.parts.reason}</Text>}
            </View>
          )}
          {changed && !stale && <Note>this card changed or was handled; close and look again</Note>}
          {!done && <Note>{note}</Note>}
        </ScrollView>
        <View style={{ gap: 8, padding: 16, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg }}>
          {done ? (
            <>
              <View style={{ backgroundColor: c.panel, borderRadius: radius.card, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Icon name={approved ? 'check' : 'close'} size={22} color={approved ? c.accent : c.muted} />
                <Text accessibilityRole="alert" style={{ color: c.text, fontSize: 16, fontWeight: '600', flex: 1 }}>{'✓ ' + note}</Text>
              </View>
              {next && <Button primary title={`Next: #${next.id}`} onPress={() => onNext(next)} />}
              <Button title="Back to approvals" onPress={onClose} />
            </>
          ) : (
            <>
              <Muted>Approving asks for your fingerprint, face or screen lock. Denying needs none and tells the agent no.</Muted>
              {p.once && <Muted>Approve once runs it but keeps asking before the next message to the same recipient.</Muted>}
              <Button primary icon="check" title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve" hint="Asks for your fingerprint, face or screen lock" />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Button title="Approve once" style={{ flex: 1 }} hidden={!p.once} disabled={off} onPress={() => void act('once')} hint="Runs it, but zephyr still asks before the next one to the same recipient" />
                <Button danger title="Deny" style={{ flex: 1 }} disabled={off} onPress={() => void act('no')} />
                <Button title="Cancel it" style={{ flex: 1 }} hidden={p.status !== 'scheduled'} disabled={off} onPress={() => void act('cancel')} />
              </View>
            </>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

export function Approvals({ v }: { v: V }) {
  const [open, setOpen] = useState<Proposal | null>(null);
  const [gone, setGone] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    // A notification tap names a card: open it once the list has it; if the fresh list lacks it, say so.
    const id = v.held;
    if (id === null) return;
    const p = v.proposals.find((x) => x.id === id);
    if (p) {
      session.hold(null);
      setOpen(p);
      return;
    }
    void session.loadProposals().then(() => {
      if (session.getView().held !== id || session.getView().proposals.some((x) => x.id === id)) return;
      session.hold(null);
      setGone(`#${id} was already handled or expired`);
    });
  }, [v.held, v.proposals]);
  const list = waiting(v.proposals);
  const later = v.proposals.filter((p) => p.status === 'scheduled');
  const refresh = (
    <RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void session.loadProposals().finally(() => setRefreshing(false)); }} />
  );
  return (
    <View style={{ flex: 1 }}>
      {list.length === 0 && later.length === 0 ? (
        <ScrollView refreshControl={refresh} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 6, padding: 24 }}>
          <Note>{gone}</Note>
          <Icon name="approvals" size={48} color={c.muted} />
          <Text style={[s.text, { fontWeight: '600', marginTop: 8 }]}>nothing waits for you</Text>
          <Muted style={{ textAlign: 'center' }}>Cards appear here when the agent asks before sending, posting or paying.</Muted>
        </ScrollView>
      ) : (
        <ScrollView refreshControl={refresh} contentContainerStyle={{ padding: 16, paddingTop: 0, paddingBottom: 32 }}>
          <Note>{gone}</Note>
          {list.length > 0 && <Heading>Waiting</Heading>}
          <Group>
            {list.map((p) => (
              <Row
                key={p.id}
                icon="approvals"
                iconColor={soon(p) ? c.warn : c.text}
                title={clean(`#${p.id} ${p.class ? p.class + ' · ' + (p.summary || '') : firstLine(p.card)}`)}
                subtitle={`${span(p.age_secs ?? 0)} ago · ${soon(p) ? 'expires soon, in ' : 'expires in '}${span(p.expires_in_secs ?? 0)}`}
                subtitleColor={soon(p) ? c.warn : undefined}
                label={`Approval ${p.id}, ${clean(p.class || 'card')}, ${soon(p) ? 'expires soon, in ' : 'expires in '}${span(p.expires_in_secs ?? 0)}`}
                chevron
                onPress={() => setOpen(p)}
              />
            ))}
          </Group>
          {later.length > 0 && (
            <>
              <Heading>Scheduled</Heading>
              <Group>
                {later.map((p) => (
                  <Row key={p.id} icon="clock" title={clean(`#${p.id} ${p.class || ''} · ${p.summary || firstLine(p.card)}`)}
                    subtitle={'goes by itself ' + (p.due_at ? clock(p.due_at) : 'soon')} chevron onPress={() => setOpen(p)} />
                ))}
              </Group>
            </>
          )}
        </ScrollView>
      )}
      {open && <CardSheet key={open.id} p={open} onClose={() => setOpen(null)} onNext={setOpen} />}
    </View>
  );
}
