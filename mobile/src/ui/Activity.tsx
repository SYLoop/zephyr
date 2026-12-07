import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Proposal, firstLine } from '../card';
import { clean } from '../markdown';
import { said } from '../api';
import { session, View as V } from '../session';
import { c, type } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';

const clock = (unix: number) => new Date(unix * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });

type Entry = { line: string; kind?: string };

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
  useEffect(() => {
    if (v.linked) void load();
  }, [v.linked, load]);
  const scheduled = v.proposals.filter((p: Proposal) => p.status === 'scheduled');
  const jobs: any[] = v.snapshot?.jobs || [];
  return (
    <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 32 }}>
      <Heading>Upcoming</Heading>
      {scheduled.length + jobs.length === 0 ? (
        <Muted style={{ marginLeft: 16 }}>nothing is scheduled</Muted>
      ) : (
        <Group>
          {scheduled.map((p) => (
            <Row key={p.id} icon="clock" title={clean(`#${p.id} ${p.class || ''} · ${p.summary || firstLine(p.card)}`)}
              subtitle={'goes by itself ' + (p.due_at ? clock(p.due_at) : 'soon')} />
          ))}
          {jobs.map((j, i) => (
            <Row key={'j' + i} icon="clock" title={clean(String(j.name))} trailing={<Muted>{clock(j.next_unix)}</Muted>} />
          ))}
        </Group>
      )}
      <Heading>Activity</Heading>
      <Note>{note}</Note>
      {entries.length > 0 && (
        <Group>
          {entries.map((item, i) => {
            const tool = item.kind === 'tool';
            return (
              <Row key={i} icon="activity" iconColor={tool ? c.muted : c.text}>
                <Text style={[type.body, { color: c.text }, tool && { color: c.muted, fontSize: 14, lineHeight: 20 }]}>{clean(item.line)}</Text>
              </Row>
            );
          })}
        </Group>
      )}
      {next ? <View style={{ marginTop: 12 }}><Button title="Older" onPress={() => void load(next)} /></View> : entries.length === 0 && !note ? <Muted style={{ marginLeft: 16 }}>nothing in the last 24 hours</Muted> : null}
    </ScrollView>
  );
}
