import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { Proposal, firstLine, kindWord } from '../card';
import { clean } from '../markdown';
import { said, sentence } from '../api';
import { session, View as V } from '../session';
import { when } from '../time';
import { c, mono, space, type } from '../theme';
import { IconName } from './icons';
import { Button, Group, Heading, Muted, Note, Row } from './kit';
import { unbroken } from './Markdown';

type Entry = { line: string; kind?: string; at?: number; subject?: string };

/** activity.rs's kinds (`KINDS`) as words and icons; an unknown kind keeps its own word. */
const KINDS: Record<string, [string, IconName]> = {
  tool: ['Tool', 'terminal'], process: ['Process', 'terminal'], out: ['Sent out', 'share'], gate: ['Approval', 'shield'],
  proposal: ['Approval', 'shield'], refused: ['Refused', 'warn'], setting: ['Setting changed', 'settings'], job: ['Job', 'clock'],
  task: ['Task', 'activity'],
};

/** What a record was, in words: `tool main` -> `Tool · main chat`, `gate main approved` -> `Approval · main chat · approved`. */
export function what(kind: string, rest: string, subject?: string): string {
  const [word] = KINDS[kind] ?? [sentence(kind)];
  if (kind === 'setting') return word; // its text names the setting and the value
  const subj = subject ?? rest.split(' ')[0];
  const status = rest.startsWith(subj) ? rest.slice(subj.length).trim() : '';
  const who = subj === 'main' ? 'main chat' : subj.replace(/^task-(\d+)$/, 'task #$1');
  return [word, who, status].filter(Boolean).join(' · ');
}

/** A time at the right of a row: caption, muted, tabular so the column lines up. */
const Time = ({ t }: { t: string }) => <Text style={[type.caption, { color: c.muted, fontVariant: ['tabular-nums'] }]}>{t}</Text>;

/** The daemon's line, `TIME KIND SUBJECT[ STATUS]: TEXT`, as the text and what it was in words (`Tool · main chat`), with the time apart. */
export function parts(e: Entry, now = Date.now()): { text: string; what?: string; time?: string } {
  const m = /^((?:\d\d-\d\d )?\d\d:\d\d) (.*)$/s.exec(e.line);
  const rest = m ? m[2] : e.line;
  const time = e.at ? when(e.at * 1000, now) : m?.[1];
  const w = /^(\S+) ([^:\n]*?): (.*)$/s.exec(rest);
  return w ? { what: what(e.kind ?? w[1], w[2], e.subject), text: w[3], time } : { text: rest, time };
}

/** A tool record's text, `TOOL ARGS` (audit: the tool's name, then its arguments as JSON, maybe cut): the name and, for a command, the command alone. */
export function toolText(text: string): { name: string; command?: string; rest: string } {
  const [, name = text, rest = ''] = /^(\S+)(?: (.*))?$/s.exec(text) ?? [];
  try {
    const args = JSON.parse(rest);
    if (typeof args?.command === 'string') return { name, command: args.command, rest: '' };
  } catch {
    // cut, or not JSON: shown as written
  }
  return { name, rest };
}

/** Names and commands in mono, so `ls` never reads `Is`; short ones never split across lines. */
const Code = ({ children }: { children: string }) => (
  <Text style={{ fontFamily: mono, fontSize: 14 }}>{children.length <= 24 ? children.replace(/ /g, '\u00a0') : children}</Text>
);

/** Upcoming (scheduled cards and cron jobs) above the daemon's own activity record. */
export function Activity({ v }: { v: V }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(async (before?: string | null) => {
    try {
      const page = await session.rpc('zephyr.activity', before ? { before } : {});
      setEntries((e) => (before ? e : []).concat(page.entries || []));
      setNext(page.next || null);
      setNote('');
    } catch (e: any) {
      setNote(e?.code === -32601 ? '' : clean(said(e)));
    }
  }, []);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (v.linked) void load();
  }, [v.linked, load]);
  // Under 300 (a small phone at large text) the time goes under the text: a column at the right would leave it a word wide.
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const stack = width > 0 && width / Math.max(1, fontScale) < 300;
  const at = (t: string) => (stack ? { children: <Time t={t} /> } : { trailing: <Time t={t} /> });
  const scheduled = v.proposals.filter((p: Proposal) => p.status === 'scheduled');
  const jobs: any[] = v.snapshot?.jobs || [];
  return (
    <ScrollView onLayout={(e) => setWidth(e.nativeEvent.layout.width)} refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void Promise.all([load(), session.loadProposals()]).finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
      <Heading style={{ marginTop: space.md }}>Upcoming</Heading>
      {scheduled.length + jobs.length === 0 ? (
        <Muted style={{ marginLeft: 16 }}>Nothing is scheduled</Muted>
      ) : (
        <Group>
          {scheduled.map((p) => (
            // The time is in the words, so none trails.
            <Row key={p.id} icon="shield" title={clean(p.summary || firstLine(p.card))}
              subtitle={`#${p.id} ${kindWord(p)} · goes ahead ${p.due_at ? 'at ' + when(p.due_at * 1000) : 'soon'} unless you cancel`} />
          ))}
          {jobs.map((j, i) => (
            <Row key={'j' + i} icon="clock" title={clean(String(j.name))} {...(j.next_unix ? at(when(j.next_unix * 1000)) : {})} />
          ))}
        </Group>
      )}
      <Heading>Recent</Heading>
      <Note>{sentence(note)}</Note>
      {entries.length > 0 && (
        <Group>
          {entries.map((item, i) => {
            const e = parts(item);
            const t = item.kind === 'tool' ? toolText(e.text) : null;
            // A command's newlines (a parsed JSON string) read as spaces, as the daemon's one-line text does.
            const title = !t ? unbroken(sentence(clean(e.text)))
              : t.command !== undefined ? <Code>{clean(`${t.name} ${t.command.replace(/\s+/g, ' ')}`)}</Code>
              : <><Code>{clean(t.name)}</Code>{t.rest ? <>{' '}{unbroken(clean(t.rest))}</> : null}</>;
            return (
              <Row key={i} icon={KINDS[item.kind ?? '']?.[1] ?? 'activity'} iconColor={item.kind === 'tool' ? c.muted : c.text} title={title}
                subtitle={e.what ? clean(e.what) : undefined} {...(e.time ? at(e.time) : {})} />
            );
          })}
        </Group>
      )}
      {next ? <View style={{ marginTop: space.md }}><Button variant="secondary" title="Older" onPress={() => void load(next)} /></View> : entries.length === 0 && !note ? <Muted style={{ marginLeft: 16 }}>Nothing in the last 24 hours</Muted> : null}
    </ScrollView>
  );
}
