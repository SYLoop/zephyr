import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, ScrollView, Text, View } from 'react-native';
import { Proposal, cardHash, firstLine, sheetParts, span } from '../card';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import { c, mono } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Muted, Note, Row, s } from './kit';

export const waiting = (list: Proposal[]) => list.filter((p) => p.status !== 'scheduled');

function CardSheet({ p, onClose }: { p: Proposal; onClose: () => void }) {
  // The hash and text are taken once on open: an open sheet is never rebuilt, it greys out instead.
  const shown = useRef({ hash: cardHash(p), parts: sheetParts(p) }).current;
  const [note, setNote] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(false);
  const v = session.getView();
  const now = v.proposals.find((x) => x.id === p.id);
  const changed = !now || cardHash(now) !== shown.hash;
  const dead = stale || changed;
  const left = p.status === 'scheduled' ? '' : ' · expires in ' + span(p.expires_in_secs ?? 0);
  const act = async (verb: 'ok' | 'once' | 'no' | 'cancel') => {
    setBusy(true);
    setNote('');
    const r = await session.decide(p, verb);
    setBusy(false);
    if (r.ok) setStale(true);
    setNote(r.text);
  };
  const off = busy || dead;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, padding: 16 }}>
        <Text accessibilityRole="header" style={{ color: c.text, fontSize: 18, fontWeight: '600', marginBottom: 8 }}>{`#${p.id}${left}`}</Text>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 10 }}>
          <View style={{ backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 8, padding: 12, opacity: dead ? 0.45 : 1 }}>
            <Text selectable accessibilityLabel={'card: ' + shown.parts.card} style={{ color: c.text, fontFamily: mono, fontSize: 14 }}>{shown.parts.card}</Text>
          </View>
          {shown.parts.reason !== null && (
            <View>
              <Button title={reason ? 'Hide what the agent says' : 'What the agent says'} onPress={() => setReason(!reason)} />
              {reason && <Text selectable style={{ color: c.muted, marginTop: 8 }}>{shown.parts.reason}</Text>}
            </View>
          )}
          {changed && !stale && <Note>this card changed or was handled; close and look again</Note>}
          <Note>{note}</Note>
        </ScrollView>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          <Button primary title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve with fingerprint" />
          <Button title="Approve once" hidden={!p.once} disabled={off} onPress={() => void act('once')} />
          <Button title="Deny" disabled={off} onPress={() => void act('no')} />
          <Button title="Cancel it" hidden={p.status !== 'scheduled'} disabled={off} onPress={() => void act('cancel')} />
          <Button title="Close" onPress={onClose} />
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
        contentContainerStyle={{ padding: 12 }}
        ListEmptyComponent={<Muted>nothing waits for you</Muted>}
        renderItem={({ item: p }) => (
          <Row onPress={() => setOpen(p)} label={`approval ${p.id}`}>
            <Text style={s.text}>{`#${p.id} ${p.class ? p.class + ' · ' + (p.summary || '') : clean(firstLine(p.card))}`}</Text>
            <Muted>{`${span(p.age_secs ?? 0)} ago · expires in ${span(p.expires_in_secs ?? 0)}`}</Muted>
          </Row>
        )}
      />
      {open && <CardSheet key={open.id} p={open} onClose={() => setOpen(null)} />}
    </View>
  );
}
