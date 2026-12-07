import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { Proposal, cardHash, firstLine, sheetParts, span } from '../card';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { c, mono, radius, TARGET } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CloseIcon } from './icons';
import { Button, Muted, Note, Row, s } from './kit';

export const waiting = (list: Proposal[]) => list.filter((p) => p.status !== 'scheduled');

function CardSheet({ p, onClose }: { p: Proposal; onClose: () => void }) {
  // The hash and text are taken once on open: an open sheet is never rebuilt, it greys out instead.
  const shown = useRef({ hash: cardHash(p), parts: sheetParts(p) }).current;
  const [note, setNote] = useState('');
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(false);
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
    setNote(r.text);
    (closeRef.current as unknown as HTMLElement | null)?.focus?.();
  };
  const off = busy || dead;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 8 }}>
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, fontWeight: '600', flex: 1 }}>{`#${p.id}${done ? ' · handled' : left}`}</Text>
          <Pressable ref={closeRef} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={{ width: TARGET, height: TARGET, borderRadius: TARGET / 2, backgroundColor: c.panel, justifyContent: 'center', alignItems: 'center' }}>
            <CloseIcon />
          </Pressable>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }}>
          <View style={{ backgroundColor: c.panel, borderRadius: radius.card, padding: 16, opacity: dead ? 0.45 : 1 }}>
            <Text selectable accessibilityLabel={'card: ' + shown.parts.card} style={{ color: c.text, fontFamily: mono, fontSize: 14, lineHeight: 21 }}>{shown.parts.card}</Text>
          </View>
          {shown.parts.reason !== null && (
            <View>
              <Button title={reason ? 'Hide what the agent says' : 'What the agent says'} onPress={() => setReason(!reason)} />
              {reason && <Text selectable style={{ color: c.muted, marginTop: 8, lineHeight: 21 }}>{shown.parts.reason}</Text>}
            </View>
          )}
          {changed && !stale && <Note>this card changed or was handled; close and look again</Note>}
          {done ? (
            <Text accessibilityRole="alert" style={{ color: c.accent, fontSize: 16, fontWeight: '600' }}>{'✓ ' + note}</Text>
          ) : (
            <Note>{note}</Note>
          )}
        </ScrollView>
        <View style={{ gap: 8, padding: 16, borderTopWidth: 1, borderTopColor: c.line, backgroundColor: c.bg }}>
          <Muted>Approving asks for your fingerprint, face or screen lock. Denying needs none and tells the agent no.</Muted>
          <Button primary title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve" hint="Asks for your fingerprint, face or screen lock" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button title="Approve once" style={{ flex: 1 }} hidden={!p.once} disabled={off} onPress={() => void act('once')} />
            <Pressable accessibilityRole="button" accessibilityLabel="Deny" accessibilityState={{ disabled: off }} disabled={off} onPress={() => void act('no')} style={({ pressed }) => [s.btn, { flex: 1 }, off && { opacity: 0.45 }, pressed && { opacity: 0.7 }]}>
              <Text style={[s.btnText, { color: c.danger }]}>Deny</Text>
            </Pressable>
            <Button title="Cancel it" style={{ flex: 1 }} hidden={p.status !== 'scheduled'} disabled={off} onPress={() => void act('cancel')} />
          </View>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

export function Approvals({ v }: { v: V }) {
  const [open, setOpen] = useState<Proposal | null>(null);
  useEffect(() => {
    // A notification tap names a card: open it once the list has it.
    if (v.held === null) return;
    const p = v.proposals.find((x) => x.id === v.held);
    if (p) {
      session.hold(null);
      setOpen(p);
    }
  }, [v.held, v.proposals]);
  const list = waiting(v.proposals);
  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={list}
        keyExtractor={(p) => String(p.id)}
        contentContainerStyle={{ padding: 16, flexGrow: 1 }}
        ListEmptyComponent={
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 6, padding: 24 }}>
            <Text style={[s.text, { fontWeight: '600' }]}>nothing waits for you</Text>
            <Muted style={{ textAlign: 'center' }}>Cards appear here when the agent asks before sending, posting or paying.</Muted>
          </View>
        }
        renderItem={({ item: p }) => (
          <Row onPress={() => setOpen(p)}>
            <Text style={s.text}>{clean(`#${p.id} ${p.class ? p.class + ' · ' + (p.summary || '') : firstLine(p.card)}`)}</Text>
            <Muted style={(p.expires_in_secs ?? 0) < 300 ? { color: c.warn } : undefined}>{`${span(p.age_secs ?? 0)} ago · expires in ${span(p.expires_in_secs ?? 0)}`}</Muted>
          </Row>
        )}
      />
      {open && <CardSheet key={open.id} p={open} onClose={() => setOpen(null)} />}
    </View>
  );
}
