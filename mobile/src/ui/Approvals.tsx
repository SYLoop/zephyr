import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Modal, Platform, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { CardLine, Kind, Proposal, cardHash, cardLines, kindOf, kindWord, lapsed, secsLeft, span, subject } from '../card';
import { session, View as V } from '../session';
import { when } from '../time';
import * as Haptics from 'expo-haptics';
import { BAR, c, font, mono, radius, space, type } from '../theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { announce } from './announce';
import { Icon, IconName } from './icons';
import { Button, Group, Heading, IconButton, Muted, Note, Row, s as kit } from './kit';
import { useModal } from './Menu';
import { hangul, unbroken, wraps } from './Markdown';
import { sentence } from '../api';

// An expired card no longer waits: the daemon takes no answer to it and drops it from its list soon after.
export const waiting = (list: Proposal[], now = Date.now()) => list.filter((p) => p.status !== 'scheduled' && !lapsed(p, now));

const soon = (p: Proposal, now: number) => secsLeft(p, now) < 300;
const ICON: Record<Kind, IconName> = { message: 'chat', post: 'share', payment: 'payment', command: 'terminal', call: 'phone', browser: 'link', connector: 'link', other: 'shield' };
const due = (p: Proposal) => (p.due_at ? 'at ' + when(p.due_at * 1000) : 'soon');
const goes = (p: Proposal) => 'goes by itself ' + due(p);
// `short`: the sheet's header, where the warn colour alone says soon.
function expires(p: Proposal, now: number, long = false, short = false) {
  const left = secsLeft(p, now);
  if (left <= 0) return 'expired';
  return (left < 300 && !short ? 'expires soon, in ' : 'expires in ') + span(left, long);
}
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
const RESULT = { ok: 'Approved', once: 'Approved', no: 'Denied', cancel: 'Cancelled' } as const;
type Verb = keyof typeof RESULT;
// The daemon's reply when it only repeats the headline: not shown under it.
const BARE = /^(\[zephyr\] )?(approved|denied|dropped|cancelled) #\d+\.?$/i;

/** The clock the time left is counted on: every 15 s, every second while a card is under 2 minutes. */
function useNow(list: Proposal[]) {
  const [now, setNow] = useState(Date.now);
  const fast = list.some((p) => p.status !== 'scheduled' && secsLeft(p, now) > 0 && secsLeft(p, now) <= 120);
  useEffect(() => {
    if (!list.length) return;
    const t = setInterval(() => setNow(Date.now()), fast ? 1000 : 15000);
    return () => clearInterval(t);
  }, [fast, list.length]);
  return now;
}

/** Screen-reader (native) or keyboard (web) focus on a heading, without making it a Tab stop. */
function focusOn(target: unknown) {
  if (!target) return;
  if (Platform.OS !== 'web') {
    const node = findNodeHandle(target as View);
    if (node) AccessibilityInfo.setAccessibilityFocus(node);
    return;
  }
  const el = target as HTMLElement;
  if (!el.hasAttribute?.('tabindex')) {
    el.setAttribute('tabindex', '-1');
    el.style.outline = 'none';
  }
  el.focus?.({ preventScroll: true });
}

/** One line of the daemon's card: label over value, or the line as it came. */
function Line({ l, dim }: { l: CardLine; dim: boolean }) {
  const ink = dim ? c.muted : c.text;
  // A payment's amount stands out in place; the rest by kind: code in mono, row text.
  const value = l.code ? { fontFamily: mono, fontSize: 14, lineHeight: 21 } : l.label?.toLowerCase() === 'amount' ? [type.title, font('600')] : type.row;
  // The head and the chat's `/ok N` foot are the daemon's too: kept, as captions.
  if (l.meta) return <Text selectable {...hangul} style={[type.caption, { color: c.muted }, wraps]}>{l.value}</Text>;
  if (!l.label) return <Text selectable {...hangul} style={[l.code ? value : type.small, { color: ink }, wraps]}>{l.code ? l.value : unbroken(l.value)}</Text>;
  return (
    <View style={{ gap: 2 }}>
      <Text selectable style={[type.caption, font('500'), { color: c.muted }]}>{l.label}</Text>
      <Text selectable {...hangul} style={[value, { color: ink }, wraps]}>{l.code ? l.value : unbroken(l.value)}</Text>
    </View>
  );
}

// The one way out of a settled sheet (web: focus goes to it).
const EXIT = '[aria-label^="Next approval: "], [aria-label="Back to approvals"]';

function CardSheet({ p, v, now, onClose, onNext }: { p: Proposal; v: V; now: number; onClose: () => void; onNext: (n: Proposal) => void }) {
  // The hash and text are taken once on open: an open sheet is never rebuilt, it dims instead.
  const shown = useRef({ hash: cardHash(p), lines: cardLines(p) }).current;
  const [note, setNote] = useState('');
  const [stale, setStale] = useState(false);
  const [done, setDone] = useState<Verb | null>(null);
  const [busy, setBusy] = useState(false);
  const [under, setUnder] = useState(false);
  const { width, height, fontScale } = useWindowDimensions();
  // Measured, so large text and page zoom count: Approve once and Deny side by side truncate under
  // ~340 of room; under ~700 tall the buttons tighten so the card keeps its room to scroll.
  const [box, setBox] = useState({ w: width, h: height });
  const stack = box.w / fontScale < 340;
  const tight = box.h / fontScale < 700;
  // The buttons follow the content while it all fits, and pin to the bottom only once it doesn't. On
  // a short sheet (under 560: 360x780 at 150% zoom) pinned buttons would hide the card: they always scroll after it.
  const [size, setSize] = useState({ area: 0, content: 0, foot: 0 });
  const fit = (k: keyof typeof size) => (e: { nativeEvent: { layout: { height: number } } }) => {
    const h = e.nativeEvent.layout.height;
    setSize((o) => (Math.abs(o[k] - h) < 1 ? o : { ...o, [k]: h }));
  };
  const pinned = box.h / fontScale >= 560 && size.content + size.foot + space.xs > size.area;
  const offline = !v.linked;
  const cur = v.proposals.find((x) => x.id === p.id);
  const changed = !cur || cardHash(cur) !== shown.hash;
  const dead = stale || changed;
  const live = cur ?? p;
  const sched = p.status === 'scheduled';
  // Expired (still listed or since dropped by the daemon): nothing is left to answer.
  const expired = !done && !sched && lapsed(live, now);
  // Decided here, expired, or gone from the list (handled elsewhere): the sheet only has a way out.
  const settled = !!done || !cur || expired;
  // One source for the time left: the list's, live; once it is gone or decided it is handled.
  const left = done ? RESULT[done].toLowerCase() : expired ? 'expired' : !cur ? 'handled' : changed ? 'changed' : sched ? goes(live) : expires(live, now, false, true);
  const subjRef = useRef<Text>(null);
  // Web: react-native-web's Modal (portalled, closed by Escape) leaves the page behind it readable; useModal makes it inert.
  const boxRef = useRef<View>(null);
  useModal(boxRef, true);
  useEffect(() => {
    // Web: and the Modal (aria-modal, role dialog once shown) has no name of its own; give it the card's.
    (boxRef.current as unknown as HTMLElement | null)?.closest?.('[aria-modal]')?.setAttribute('aria-label', `Approval ${p.id}`);
    // A card opens on what it is about, not on Close.
    const t = setTimeout(() => focusOn(subjRef.current), 300);
    return () => clearTimeout(t);
  }, [p.id]);
  // A link failure is stale once the link is back, a decision's reply is not.
  useEffect(() => {
    if (v.linked && !done) setNote('');
  }, [v.linked]); // eslint-disable-line react-hooks/exhaustive-deps
  // After a decision, focus goes to the one way on.
  useEffect(() => {
    if (!done || Platform.OS !== 'web') return;
    const t = setTimeout(() => document.querySelector<HTMLElement>(EXIT)?.focus(), 50);
    return () => clearTimeout(t);
  }, [done]);
  const kind = kindOf(p);
  // `once` approves without remembering the targets as known (actions.rs): for a message or a post, its recipient.
  const person = kind === 'message' || kind === 'post';
  const issue = p.kind === 'card';
  const ran = issue ? 'The card is issued now.' : `${person ? 'zephyr sends it' : kind === 'payment' ? 'zephyr pays' : kind === 'call' ? 'zephyr places the call' : 'zephyr runs it'} now; the result comes back in chat.`;
  const after: Record<Verb, string> = { ok: ran, once: ran, no: 'The agent was told no.', cancel: "It won't go, and the agent was told." };
  const onceHint = issue
    ? 'Issues it, but zephyr still asks before the next card for the same site'
    : kind === 'payment'
      ? 'Pays it, but zephyr still asks before the next payment to the same payee'
      : person
        ? 'Sends it, but zephyr still asks before the next one to the same recipient'
        : 'Runs it, but zephyr still asks before the next one to the same place';
  const act = async (verb: Verb) => {
    setBusy(true);
    setNote('');
    const r = await session.decide(p, verb);
    setBusy(false);
    if (r.ok) setStale(true);
    setDone(r.ok ? verb : null);
    if (Platform.OS !== 'web') void Haptics.notificationAsync(r.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => null);
    // `cancelled` is the app's own word for a dismissed lock screen; a signing failure's own text
    // (a WebCrypto or Keystore message) means nothing to the owner; the daemon's refusal is shown.
    if (r.signing && r.text !== 'cancelled') console.warn('approval signing failed:', r.text);
    setNote(r.ok || !r.signing ? sentence(r.text) : r.text === 'cancelled' ? 'Approval cancelled at the lock screen. Nothing was signed.' : "Couldn't sign this approval. Try again.");
    if (r.ok) announce(`${RESULT[verb]}. ${after[verb]}`);
  };
  const off = busy || dead || offline;
  const next = settled ? waiting(v.proposals, now).find((x) => x.id !== p.id) : undefined;
  const warn = !settled && !dead && !sched && soon(live, now);
  const ok = done === 'ok' || done === 'once';
  const gap = tight ? 8 : 10;
  // Settled, the card's `/ok N` foot is a command that no longer works: dropped.
  const lines = settled ? shown.lines.filter((l) => l.meta !== 'foot') : shown.lines;
  const foot = settled ? (
    <>
      <View accessibilityRole="alert" style={st.result}>
        <View style={[st.badge, { backgroundColor: ok ? c.accentSoft : c.raised }]}>
          <Icon name={ok ? 'check' : done ? 'close' : expired ? 'clock' : 'approvals'} size={20} color={ok ? c.accent : c.text} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[type.title, font('600'), { color: c.strong }]}>{done ? RESULT[done] : expired ? 'Expired' : 'Handled elsewhere'}</Text>
          <Text style={[type.small, { color: c.muted }]}>{done ? after[done] : expired ? 'zephyr no longer takes an answer to this card.' : 'It was decided or expired somewhere else; nothing is left to answer.'}</Text>
          {done && note && !BARE.test(note) ? <Text selectable {...hangul} style={[type.small, { color: c.muted }, wraps]}>{note}</Text> : null}
        </View>
      </View>
      {next ? (
        <Button primary title={`Next: ${subject(next)}`} label={`Next approval: ${subject(next)}`} onPress={() => onNext(next)} style={{ minHeight: tight ? 48 : 52 }} />
      ) : (
        <Button primary title="Back to approvals" onPress={onClose} style={{ minHeight: tight ? 48 : 52 }} />
      )}
    </>
  ) : (
    <>
      {changed && !stale && <Note style={st.note}>This card changed. Close it and open it again to read the new one.</Note>}
      <Note style={st.note}>{offline ? 'Waiting for the connection' : note}</Note>
      <Button primary icon="check" title="Approve" disabled={off} onPress={() => void act('ok')} label="Approve" hint="Asks for your fingerprint, face or screen lock" style={{ minHeight: tight ? 48 : 52 }} />
      <View style={{ flexDirection: stack ? 'column' : 'row', gap }}>
        <Button title="Approve once" style={stack ? undefined : { flex: 1 }} hidden={!p.once} disabled={off} onPress={() => void act('once')} hint={onceHint} />
        {/* A delayed card is stopped by /cancel (actions.rs `cancel`, only for `scheduled`); /no would drop it the same way. */}
        {sched ? (
          <Button danger icon="close" title="Cancel it" style={stack ? undefined : { flex: 1 }} disabled={off} onPress={() => void act('cancel')} />
        ) : (
          <Button danger icon="close" title="Deny" style={stack ? undefined : { flex: 1 }} disabled={off} onPress={() => void act('no')} />
        )}
      </View>
    </>
  );
  // One footer, in one of two places: under the content, or pinned with the content scrolling above it
  // (never under it). Same size in both, so the choice between them is stable.
  const footer = (
    <View onLayout={fit('foot')} style={[st.foot, { gap, paddingTop: tight ? space.sm : space.md, paddingBottom: tight ? space.md : space.lg }, pinned && { paddingHorizontal: space.gutter }]}>
      {/* Content scrolling under the pinned footer fades out instead of being cut. */}
      {pinned && (
        <Svg aria-hidden pointerEvents="none" style={st.fade} width="100%" height={space.xl}>
          <Defs>
            <LinearGradient id="approvalsFade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={c.bg} stopOpacity={0} />
              <Stop offset="1" stopColor={c.bg} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#approvalsFade)" />
        </Svg>
      )}
      {foot}
    </View>
  );
  const body = (
    <SafeAreaView ref={boxRef} accessibilityViewIsModal style={{ flex: 1, backgroundColor: c.bg }} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {/* A hairline under the header once the card scrolls beneath it. */}
      <View style={[st.head, { borderBottomColor: under ? c.line : 'transparent' }]}>
        <Text numberOfLines={2} style={[type.title, { color: c.strong, flex: 1 }]}>
          {`#${p.id}`}
          <Text style={[font('400'), { color: warn || expired ? c.warn : c.muted }]}>{' · ' + left}</Text>
        </Text>
        <IconButton variant="filled" name="close" label="Close" onPress={onClose} />
      </View>
      <View style={{ flex: 1 }} onLayout={fit('area')}>
        <ScrollView
          style={{ flex: 1 }}
          scrollEventThrottle={16}
          onScroll={(e) => setUnder(e.nativeEvent.contentOffset.y > 0)}
          contentContainerStyle={{ paddingHorizontal: space.gutter, paddingTop: space.xs, paddingBottom: pinned ? space.lg : 0 }}
        >
          <View style={{ gap: space.md }} onLayout={fit('content')}>
            <View style={{ gap: space.xs }}>
              <View style={st.kind}>
                <Icon name={ICON[kind]} size={18} color={c.muted} />
                <Text style={[type.caption, font('500'), { color: c.muted }]}>{cap(kindWord(p))}</Text>
              </View>
              <Text ref={subjRef} accessibilityRole="header" {...hangul} style={[type.headline, { color: c.strong }, wraps]}>{unbroken(subject(p))}</Text>
            </View>
            {/* The daemon's card, every line in order while it waits: what /ok signs. Dimmed once settled. */}
            <View style={[st.card, (dead || expired) && kit.dim]}>
              <View style={st.from}>
                <Icon name="approvals" size={14} color={c.muted} />
                <Text style={[type.caption, font('500'), { color: c.muted }]}>From zephyr</Text>
              </View>
              {lines.map((l, i) => <Line key={i} l={l} dim={dead || expired} />)}
            </View>
            {/* What the buttons do, right under the card they act on. */}
            {!settled && !dead && (
              <View style={{ gap: space.sm, paddingHorizontal: space.lg }}>
                {sched && <Muted>{`Goes by itself ${due(live)}. Approve ${person ? 'sends' : 'runs'} it now; Cancel it stops it.`}</Muted>}
                <Muted>{sched ? 'Approving asks for your fingerprint, face or screen lock. Cancelling needs none.' : 'Approving asks for your fingerprint, face or screen lock. Denying needs none and tells the agent no.'}</Muted>
                {p.once && <Muted>{`Approve once: ${onceHint.charAt(0).toLowerCase() + onceHint.slice(1)}.`}</Muted>}
              </View>
            )}
          </View>
          {!pinned && footer}
        </ScrollView>
        {pinned && footer}
      </View>
    </SafeAreaView>
  );
  return <Modal visible animationType="slide" onRequestClose={onClose} transparent={false}>{body}</Modal>;
}

const st = StyleSheet.create({
  head: { minHeight: BAR, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.gutter, borderBottomWidth: StyleSheet.hairlineWidth },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  card: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, gap: space.md },
  from: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: -space.xs },
  fade: { position: 'absolute', left: 0, right: 0, top: -space.xl },
  foot: { backgroundColor: c.bg },
  note: { marginVertical: 0, textAlign: 'center' },
  result: { backgroundColor: c.panel, borderRadius: radius.card, padding: space.lg, flexDirection: 'row', alignItems: 'center', gap: space.md },
  badge: { width: 40, height: 40, borderRadius: 20, justifyContent: 'center', alignItems: 'center' },
  empty: { width: 72, height: 72, borderRadius: 36, backgroundColor: c.panel, justifyContent: 'center', alignItems: 'center', marginBottom: space.lg },
});

// After the sheet closes, focus goes back to the row that opened it, else another row, else the
// screen's title (web; native's Modal returns it itself).
const refocus = (id: number) => {
  if (Platform.OS !== 'web') return;
  setTimeout(() => {
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    const pre = ['Approval ', 'Scheduled approval ', 'Expired approval '];
    const row = [...pre.map((w) => `[aria-label^="${w}${id},"]`), ...pre.map((w) => `[aria-label^="${w}"]`)].reduce<HTMLElement | null>((r, sel) => r ?? q(sel), null);
    if (row) row.focus();
    else focusOn(q('h1, [role="heading"][aria-level="1"]'));
  }, 50);
};

export function Approvals({ v }: { v: V }) {
  const [open, setOpen] = useState<Proposal | null>(null);
  const [gone, setGone] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const now = useNow(v.proposals);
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
  const list = waiting(v.proposals, now);
  const later = v.proposals.filter((p) => p.status === 'scheduled');
  const lapsedList = v.proposals.filter((p) => p.status !== 'scheduled' && lapsed(p, now));
  const refresh = (
    <RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void session.loadProposals().finally(() => setRefreshing(false)); }} />
  );
  return (
    <View style={{ flex: 1 }}>
      {list.length + later.length + lapsedList.length === 0 ? (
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
                    iconColor={soon(p, now) ? c.warn : c.text}
                    title={unbroken(subject(p))}
                    subtitle={`#${p.id} · ${expires(p, now)}`}
                    subtitleColor={soon(p, now) ? c.warn : undefined}
                    label={`Approval ${p.id}, ${kindWord(p)}: ${subject(p)}, ${expires(p, now, true)}`}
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
                  <Row key={p.id} icon="clock" title={unbroken(subject(p))} subtitle={`#${p.id} · ${goes(p)}`}
                    label={`Scheduled approval ${p.id}, ${kindWord(p)}: ${subject(p)}, ${goes(p)}`} chevron onPress={() => setOpen(p)} />
                ))}
              </Group>
            </>
          )}
          {/* Muted, last: the daemon drops an expired card from its list soon after. */}
          {lapsedList.length > 0 && (
            <>
              <Heading style={list.length || later.length ? undefined : { marginTop: space.md }}>Expired</Heading>
              <Group dim>
                {lapsedList.map((p) => (
                  <Row key={p.id} icon="clock" iconColor={c.muted} titleColor={c.muted} title={unbroken(subject(p))} subtitle={`#${p.id} · expired`}
                    label={`Expired approval ${p.id}, ${kindWord(p)}: ${subject(p)}`} chevron onPress={() => setOpen(p)} />
                ))}
              </Group>
            </>
          )}
        </ScrollView>
      )}
      {open && <CardSheet key={open.id} p={open} v={v} now={now} onClose={() => { setOpen(null); refocus(open.id); }} onNext={setOpen} />}
    </View>
  );
}
