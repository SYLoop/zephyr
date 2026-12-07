import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { Proposal, firstLine } from '../card';
import { clean } from '../markdown';
import { said } from '../api';
import { session, View as V } from '../session';
import { c } from '../theme';
import { Button, Muted, Note, Row, s } from './kit';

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
    <FlatList
      data={entries}
      keyExtractor={(_, i) => String(i)}
      contentContainerStyle={{ padding: 16 }}
      ListHeaderComponent={
        <View>
          <Text style={s.h}>Upcoming</Text>
          {scheduled.map((p) => (
            <Row key={p.id}>
              <Text style={s.text}>{`#${p.id} ${p.class || ''} · ${p.summary || clean(firstLine(p.card))}`}</Text>
              <Muted>{'goes by itself ' + (p.due_at ? clock(p.due_at) : 'soon')}</Muted>
            </Row>
          ))}
          {jobs.map((j, i) => (
            <Row key={'j' + i}>
              <Text style={s.text}>{clean(String(j.name))}</Text>
              <Muted>{clock(j.next_unix)}</Muted>
            </Row>
          ))}
          {scheduled.length + jobs.length === 0 && <Muted>nothing is scheduled</Muted>}
          <Text style={s.h}>Activity</Text>
          <Note>{note}</Note>
        </View>
      }
      renderItem={({ item }) => (
        <Row>
          <Text style={[s.text, item.kind === 'tool' && { color: c.muted, fontSize: 14 }]}>{clean(item.line)}</Text>
        </Row>
      )}
      ListFooterComponent={next ? <Button title="Older" onPress={() => void load(next)} /> : entries.length === 0 && !note ? <Muted>nothing in the last 24 hours</Muted> : null}
    />
  );
}
