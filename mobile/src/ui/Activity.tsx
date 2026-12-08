import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { Proposal, firstLine } from '../card';
import { clean } from '../markdown';
import { said, sentence } from '../api';
import { session, View as V } from '../session';
import { when } from '../time';
import { c, space, type } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';

type Entry = { line: string; kind?: string; at?: number };

/** A time at the right of a row: caption, muted, tabular so the column lines up. */
const Time = ({ t }: { t: string }) => <Text style={[type.caption, { color: c.muted, fontVariant: ['tabular-nums'] }]}>{t}</Text>;

/** The daemon's line, `TIME KIND SUBJECT[ STATUS]: TEXT`, as the text and what it was (`tool main`), with the time apart. */
export function parts(e: Entry, now = Date.now()): { text: string; what?: string; time?: string } {
  const m = /^((?:\d\d-\d\d )?\d\d:\d\d) (.*)$/s.exec(e.line);
  const rest = m ? m[2] : e.line;
  const time = e.at ? when(e.at * 1000, now) : m?.[1];
  const w = /^(\S+ [^:\n]*?): (.*)$/s.exec(rest);
  return w ? { what: w[1], text: w[2], time } : { text: rest, time };
}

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
  const scheduled = v.proposals.filter((p: Proposal) => p.status === 'scheduled');
  const jobs: any[] = v.snapshot?.jobs || [];
  return (
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void Promise.all([load(), session.loadProposals()]).finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ paddingHorizontal: space.gutter, paddingBottom: space.x3 }}>
      <Heading style={{ marginTop: space.md }}>Upcoming</Heading>
      {scheduled.length + jobs.length === 0 ? (
        <Muted style={{ marginLeft: 16 }}>Nothing is scheduled</Muted>
      ) : (
        <Group>
          {scheduled.map((p) => (
            <Row key={p.id} icon="clock" title={clean(p.summary || firstLine(p.card))} subtitle={clean(`#${p.id}${p.class ? ' ' + p.class : ''} · goes by itself`)}
              trailing={<Time t={p.due_at ? when(p.due_at * 1000) : 'Soon'} />} />
          ))}
          {jobs.map((j, i) => (
            <Row key={'j' + i} icon="clock" title={clean(String(j.name))} trailing={j.next_unix ? <Time t={when(j.next_unix * 1000)} /> : undefined} />
          ))}
        </Group>
      )}
      <Heading>Recent</Heading>
      <Note>{sentence(note)}</Note>
      {entries.length > 0 && (
        <Group>
          {entries.map((item, i) => {
            const e = parts(item);
            return (
              <Row key={i} icon="activity" iconColor={item.kind === 'tool' ? c.muted : c.text} title={clean(e.text)}
                subtitle={e.what ? clean(e.what) : undefined} trailing={e.time ? <Time t={e.time} /> : undefined} />
            );
          })}
        </Group>
      )}
      {next ? <View style={{ marginTop: space.md }}><Button variant="secondary" title="Older" onPress={() => void load(next)} /></View> : entries.length === 0 && !note ? <Muted style={{ marginLeft: 16 }}>Nothing in the last 24 hours</Muted> : null}
    </ScrollView>
  );
}
