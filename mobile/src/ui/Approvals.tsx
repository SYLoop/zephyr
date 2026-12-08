import React, { useEffect, useRef, useState } from 'react';
import { Modal, Platform, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { CardLine, Kind, Proposal, cardHash, cardLines, kindOf, kindWord, span, subject } from '../card';
import { session, View as V } from '../session';
import { when } from '../time';
import * as Haptics from 'expo-haptics';
import { BAR, c, font, mono, radius, space, type } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { Icon, IconName } from './icons';
import { Button, Group, Heading, IconButton, Muted, Note, Row, s as kit } from './kit';

export const waiting = (list: Proposal[]) => list.filter((p) => p.status !== 'scheduled');

export const clock = (unix: number) => new Date(unix * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const soon = (p: Proposal) => (p.expires_in_secs ?? 0) < 300;
// shortcut: payment and command borrow the nearest glyphs (key, summary) until icons.tsx has its own.
const ICON: Record<Kind, IconName> = { message: 'chat', post: 'share', payment: 'key', command: 'summary', call: 'phone', browser: 'link', other: 'approvals' };
const goes = (p: Proposal) => 'goes by itself ' + (p.due_at ? when(p.due_at * 1000) : 'soon');
// `short`: the sheet's header, where the warn colour alone says soon.
const expires = (p: Proposal, long = false, short = false) => (soon(p) && !short ? 'expires soon, in ' : 'expires in ') + span(p.expires_in_secs ?? 0, long);
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const RESULT = { ok: 'Approved', once: 'Approved', no: 'Denied', cancel: 'Cancelled' } as const;
type Verb = keyof typeof RESULT;

/** One line of the daemon's card: label over value, or the line as it came. */
function Line({ l, dim }: { l: CardLine; dim: boolean }) {
  const ink = dim ? c.muted : c.text;
  const value = l.code ? { fontFamily: mono, fontSize: 14, lineHeight: 21 } : type.row;
  if (!l.label) return <Text selectable style={[l.code ? value : type.small, { color: ink }]}>{l.value}</Text>;
  return (
    <View style={{ gap: 2 }}>
      <Text selectable style={[type.caption, font('500'), { color: c.muted }]}>{l.label}</Text>
      <Text selectable style={[value, { color: ink }]}>{l.value}</Text>
    </View>
  );
}

function CardSheet({ p, onClose, onNext }: { p: Proposal; onClose: () => void; onNext: (n: Proposal) => void }) {
  // The hash and text are taken once on open: an open sheet is never rebuilt, it dims instead.
  const shown = useRef({ hash: cardHash(p), lines: cardLines(p) }).current;
  const [note, setNote] = useState('');
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState<Verb | null>(null);
  const [busy, setBusy] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  // Approve once and Deny side by side truncate under ~340 dp of room (320 wide, or large text).
  const stack = width / fontScale < 340;
  const v = session.getView();
  const now = v.proposals.find((x) => x.id === p.id);
  const changed = !now || cardHash(now) !== shown.hash;
  const dead = stale || changed;
  const live = now ?? p;
  // One source for the time left: the list's, live; once it is gone or decided it is handled.
  const left = done || !now ? 'handled' : changed ? 'changed' : p.status === 'scheduled' ? goes(live) : expires(live, false, true);
  const closeRef = useRef<View>(null);
  const headRef = useRef<View>(null);
  useEffect(() => {
    // Web: react-native-web's Modal (aria-modal, role dialog once shown) has no name of its own; give it the card's.
    (headRef.current as unknown as HTMLElement | null)?.closest?.('[aria-modal]')?.setAttribute('aria-label', `Approval ${p.id}`);
  }, [p.id]);
  const kind = kindOf(p);
  const act = async (verb: Verb) => {
    setBusy(true);
    setNote('');
    const r = await session.decide(p, verb);
    setBusy(false);
    if (r.ok) setStale(true);
    setDone(r.ok ? verb : null);
    if (Platform.OS !== 'web') void Haptics.notificationAsync(r.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => null);
    // `cancelled` is the app's own word for a dismissed lock screen, not the daemon's.
    setNote(!r.ok && r.text === 'cancelled' ? 'Approval cancelled at the lock screen. Nothing was signed.' : r.text);
    (closeRef.current as unknown as HTMLElement | null)?.focus?.();
  };
  const off = busy || dead;
  const next = done ? waiting(session.getView().proposals).find((x) => x.id !== p.id) : undefined;
  // `once` approves without remembering the targets as known (actions.rs): for a message or a post, its recipient.
  const person = kind === 'message' || kind === 'post';
  const onceHint = person ? 'Sends it, but zephyr still asks before the next one to the same recipient' : 'Runs it, but zephyr still asks before the next one to the same place';
  const warn = !done && !dead && p.status !== 'scheduled' && soon(live);
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>
      <SafeAreaView accessibilityViewIsModal style={{ flex: 1, backgroundColor: c.bg }}>
        <View ref={headRef} style={st.head}>
          <Text numberOfLines={2} style={[type.title, { color: c.strong, flex: 1 }]}>
            {`#${p.id}`}
            <Text style={[font('400'), { color: warn ? c.warn : c.muted }]}>{' · ' + left}</Text>
          </Text>
          {/* Focus moves here after a decision. */}
          <IconButton ref={closeRef} variant="filled" name="close" label="Close" onPress={onClose} />
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: space.md, paddingHorizontal: space.gutter, paddingTop: space.xs, paddingBottom: space.xl }}>
          <View style={{ gap: space.xs }}>
            <View style={st.kind}>
              <Icon name={ICON[kind]} size={18} color={c.muted} />
              <Text style={[type.caption, font('500'), { color: c.muted }]}>{cap(kindWord(p))}</Text>
            </View>
            <Text accessibilityRole="header" style={[type.headline, { color: c.strong }]}>{subject(p)}</Text>
          </View>
          {/* The daemon's card, every line in order: what /ok signs. Dimmed by its fill, never its text. */}
          <View style={[st.card, dead && kit.dim]}>
            <View style={st.from}>
              <Icon name="approvals" size={14} color={c.muted} />
              <Text style={[type.caption, font('500'), { color: c.muted }]}>From zephyr</Text>
            </View>
            {shown.lines.map((l, i) => <Line key={i} l={l} dim={dead} />)}
          </View>
          {!done && (
            <View style={{ gap: space.sm, paddingHorizontal: space.xs }}>
              <Muted>Approving asks for your fingerprint, face or screen lock. Denying needs none and tells the agent no.</Muted>
              {p.once && <Muted>{`Approve once: ${onceHint.charAt(0).toLowerCase() + onceHint.slice(1)}.`}</Muted>}
            </View>
          )}
        </ScrollView>
        <View style={st.foot}>
          {/* Content scrolling under the pinned footer fades out instead of being cut. */}
          <Svg aria-hidden pointerEvents="none" style={st.fade} width="100%" height={space.xl}>
            <Defs>
              <LinearGradient id="approvalsFade" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={c.bg} stopOpacity={0} />
                <Stop offset="1" stopColor={c.bg} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#approvalsFade)" />
          </Svg>
          {done ? (
            <>
              <View accessibilityRole="alert" style={st.result}>
                <View style={[st.badge, { backgroundColor: done === 'ok' || done === 'once' ? c.accentSoft : c.raised }]}>
                  <Icon name={done === 'ok' || done === 'once' ? 'check' : 'close'} size={20} color={done === 'ok' || done === 'once' ? c.accent : c.text} />
                </View>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[type.title, font('600'), { color: c.strong }]}>{RESULT[done]}</Text>
                  {note ? <Text selectable style={[type.small, { color: c.muted }]}>{note}</Text> : null}
                </View>
              </View>
              {next && <Button primary title={`Next: #${next.id}`} onPress={() => onNext(next)} style={{ minHeight: 52 }} />}
              <Button title="Back to approvals" onPress={onClose} />
            </>
          ) : (
            <>
              {changed && !stale && <Note style={st.note}>{now ? 'This card changed. Close it and open it again to read the new one.' : 'This card was handled elsewhere or expired.'}</Note>}
              <Note style={st.note}>{note}</Note>
              <Button primary icon="check" title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve" hint="Asks for your fingerprint, face or screen lock" style={{ minHeight: 52 }} />
              <View style={{ flexDirection: stack ? 'column' : 'row', gap: 10 }}>
                <Button title="Approve once" style={stack ? undefined : { flex: 1 }} hidden={!p.once} disabled={off} onPress={() => void act('once')} hint={onceHint} />
                <Button danger icon="close" title="Deny" style={stack ? undefined : { flex: 1 }} disabled={off} onPress={() => void act('no')} />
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
  head: { minHeight: BAR, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.gutter },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  card: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, gap: space.md },
  from: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: -space.xs },
  fade: { position: 'absolute', left: 0, right: 0, top: -space.xl },
  foot: { gap: 10, paddingHorizontal: space.gutter, paddingTop: space.md, paddingBottom: space.lg, backgroundColor: c.bg },
  note: { marginVertical: 0, textAlign: 'center' },
  result: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { width: 40, height: 40, borderRadius: 20, justifyContent: 'center', alignItems: 'center' },
  empty: { width: 72, height: 72, borderRadius: 36, backgroundColor: c.panel, justifyContent: 'center', alignItems: 'center', marginBottom: space.lg },
});

// After the sheet closes, focus goes back to the row that opened it (web; native's Modal returns it itself).
const refocus = (id: number) => {
  if (Platform.OS !== 'web') return;
  setTimeout(() => {
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    (q(`[aria-label^="Approval ${id},"]`) ?? q(`[aria-label^="Scheduled approval ${id},"]`) ?? q('[aria-label^="Approval "]'))?.focus();
  }, 50);
};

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
          <Text style={[type.title, { color: c.text, textAlign: 'center' }]}>Nothing waits for you</Text>
          <Muted style={{ textAlign: 'center', maxWidth: 280, marginTop: 6 }}>Cards appear here when the agent asks before sending, posting or paying.</Muted>
        </ScrollView>
      ) : (
        <ScrollView refreshControl={refresh} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
          <Note>{gone}</Note>
          {list.length > 0 && (
            <>
              <Heading style={{ marginTop: space.md }}>Waiting</Heading>
              <Group>
                {list.map((p) => (
                  <Row
                    key={p.id}
                    icon={ICON[kindOf(p)]}
                    iconColor={soon(p) ? c.warn : c.text}
                    title={subject(p)}
                    subtitle={`#${p.id} · ${expires(p)}`}
                    subtitleColor={soon(p) ? c.warn : undefined}
                    label={`Approval ${p.id}, ${kindWord(p)}: ${subject(p)}, ${expires(p, true)}`}
                    chevron
                    onPress={() => setOpen(p)}
                  />
                ))}
              </Group>
            </>
          )}
          {later.length > 0 && (
            <>
              <Heading style={list.length ? undefined : { marginTop: space.md }}>Scheduled</Heading>
              <Group>
                {later.map((p) => (
                  <Row key={p.id} icon="clock" title={subject(p)} subtitle={`#${p.id} · ${goes(p)}`}
                    label={`Scheduled approval ${p.id}, ${kindWord(p)}: ${subject(p)}, ${goes(p)}`} chevron onPress={() => setOpen(p)} />
                ))}
              </Group>
            </>
          )}
        </ScrollView>
      )}
      {open && <CardSheet key={open.id} p={open} onClose={() => { setOpen(null); refocus(open.id); }} onNext={setOpen} />}
    </View>
  );
}
