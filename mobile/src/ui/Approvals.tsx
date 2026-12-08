import React, { useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Proposal, cardHash, firstLine, sheetParts, span } from '../card';
import { clean } from '../markdown';
import { session, View as V } from '../session';
import * as Haptics from 'expo-haptics';
import { BAR, c, font, mono, radius, space, type } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from './icons';
import { Button, Group, Heading, Muted, Note, ring, Row, s } from './kit';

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
  const left = done ? ' · handled' : p.status === 'scheduled' ? ' · goes by itself ' + (p.due_at ? clock(p.due_at) : 'soon') : ' · expires in ' + span(p.expires_in_secs ?? 0);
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
  const says = reason ? 'Hide what the agent says' : 'What the agent says';
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={st.head}>
          <Text accessibilityRole="header" numberOfLines={1} style={[type.title, { color: c.strong, flex: 1 }]}>
            {`#${p.id}`}
            <Text style={[font('400'), { color: !done && soon(p) && p.status !== 'scheduled' ? c.warn : c.muted }]}>{left}</Text>
          </Text>
          {/* IconButton's look (filled 44), as a Pressable so focus can move here after a decision. */}
          <Pressable ref={closeRef} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}
            style={(x) => [st.close, { backgroundColor: x.pressed ? c.raised : c.panel }, ring(x)]}>
            <Icon name="close" size={22} color={c.text} />
          </Pressable>
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: space.md, paddingHorizontal: space.gutter, paddingTop: space.xs, paddingBottom: space.xxl }}>
          {p.class ? <Text style={[type.headline, { color: c.strong, marginBottom: space.xs }]}>{title(p)}</Text> : null}
          {/* The daemon's card: what /ok signs. Set apart from anything the agent wrote. */}
          <View style={[st.card, dead && { opacity: 0.45 }]}>
            <View style={st.from}>
              <Icon name="approvals" size={14} color={c.muted} />
              <Text style={[type.caption, font('500'), { color: c.muted }]}>From zephyr</Text>
            </View>
            <Text selectable accessibilityLabel={'card: ' + shown.parts.card} style={{ color: c.text, fontFamily: mono, fontSize: 14, lineHeight: 21 }}>{shown.parts.card}</Text>
          </View>
          {shown.parts.reason !== null && (
            // One panel, no divider: the agent's words sit under their own row, apart from the card.
            <View style={s.group}>
              <Row icon="chat" iconColor={c.muted} title={says} label={says} onPress={() => setReason(!reason)} trailing={<Icon name={reason ? 'chevronDown' : 'chevronRight'} size={18} color={c.muted} />} />
              {reason && (
                <View style={st.quote}>
                  <Text selectable style={[type.small, { color: c.muted }]}>{shown.parts.reason}</Text>
                </View>
              )}
            </View>
          )}
          {changed && !stale && <Note>this card changed or was handled; close and look again</Note>}
          {!done && <Note>{note}</Note>}
        </ScrollView>
        <View style={st.foot}>
          {done ? (
            <>
              <View style={st.result}>
                <View style={[st.badge, { backgroundColor: approved ? c.accentSoft : c.raised }]}>
                  <Icon name={approved ? 'check' : 'close'} size={18} color={approved ? c.accent : c.muted} />
                </View>
                <Text accessibilityRole="alert" style={[type.row, font('600'), { color: c.strong, flex: 1 }]}>{'✓ ' + note}</Text>
              </View>
              {next && <Button primary title={`Next: #${next.id}`} onPress={() => onNext(next)} style={{ minHeight: 52 }} />}
              <Button title="Back to approvals" onPress={onClose} />
            </>
          ) : (
            <>
              <Muted>Approving asks for your fingerprint, face or screen lock. Denying needs none and tells the agent no.</Muted>
              {p.once && <Muted>Approve once runs it but keeps asking before the next message to the same recipient.</Muted>}
              <Button primary icon="check" title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve" hint="Asks for your fingerprint, face or screen lock" style={{ minHeight: 52, marginTop: space.xs }} />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button title="Approve once" style={{ flex: 1 }} hidden={!p.once} disabled={off} onPress={() => void act('once')} hint="Runs it, but zephyr still asks before the next one to the same recipient" />
                <Button danger icon="close" title="Deny" style={{ flex: 1 }} disabled={off} onPress={() => void act('no')} />
              </View>
              {/* Its own row: three side by side truncate below ~430 wide. */}
              <Button title="Cancel it" hidden={p.status !== 'scheduled'} disabled={off} onPress={() => void act('cancel')} />
            </>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  head: { height: BAR, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.gutter },
  close: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: c.rim, borderTopColor: c.rimTop },
  card: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, gap: space.sm },
  from: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  quote: { paddingLeft: 54, paddingRight: space.lg, paddingBottom: space.lg, marginTop: -space.xs }, // under the row's title (16 + 24 + 14)
  foot: { gap: 10, paddingHorizontal: space.gutter, paddingTop: space.md, paddingBottom: space.lg, backgroundColor: c.bg },
  result: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { width: 32, height: 32, borderRadius: 16, justifyContent: 'center', alignItems: 'center' },
  empty: { width: 72, height: 72, borderRadius: 36, backgroundColor: c.panel, justifyContent: 'center', alignItems: 'center', marginBottom: space.lg },
});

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
        <ScrollView refreshControl={refresh} contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: space.xxl, paddingBottom: space.x5 }}>
          <Note>{gone}</Note>
          <View style={st.empty}><Icon name="approvals" size={40} color={c.faint} /></View>
          <Text style={[type.title, { color: c.text, textAlign: 'center' }]}>nothing waits for you</Text>
          <Muted style={{ textAlign: 'center', maxWidth: 280, marginTop: 6 }}>Cards appear here when the agent asks before sending, posting or paying.</Muted>
        </ScrollView>
      ) : (
        <ScrollView refreshControl={refresh} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
          <Note>{gone}</Note>
          {list.length > 0 && (
            <>
              <Heading style={{ marginTop: space.md }}>Waiting</Heading>
              <Group>
                {list.map((p) => {
                  const left = `${soon(p) ? 'expires soon, in ' : 'expires in '}${span(p.expires_in_secs ?? 0)}`;
                  return (
                    <Row
                      key={p.id}
                      icon="approvals"
                      iconColor={soon(p) ? c.warn : c.text}
                      title={clean(`#${p.id} ${p.class ? p.class + ' · ' + (p.summary || '') : firstLine(p.card)}`)}
                      subtitle={`${span(p.age_secs ?? 0)} ago · ${left}`}
                      subtitleColor={soon(p) ? c.warn : undefined}
                      label={`Approval ${p.id}, ${clean(p.class || 'card')}, ${left}`}
                      chevron
                      onPress={() => setOpen(p)}
                    />
                  );
                })}
              </Group>
            </>
          )}
          {later.length > 0 && (
            <>
              <Heading style={list.length ? undefined : { marginTop: space.md }}>Scheduled</Heading>
              <Group>
                {later.map((p) => {
                  const when = 'goes by itself ' + (p.due_at ? clock(p.due_at) : 'soon');
                  return (
                    <Row key={p.id} icon="clock" title={clean(`#${p.id} ${p.class || ''} · ${p.summary || firstLine(p.card)}`)}
                      subtitle={when} label={`Scheduled approval ${p.id}, ${clean(p.class || 'card')}, ${when}`} chevron onPress={() => setOpen(p)} />
                  );
                })}
              </Group>
            </>
          )}
        </ScrollView>
      )}
      {open && <CardSheet key={open.id} p={open} onClose={() => setOpen(null)} onNext={setOpen} />}
    </View>
  );
}
