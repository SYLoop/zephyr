import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { Proposal, firstLine } from '../card';
import { clean } from '../markdown';
import { said } from '../api';
import { session, View as V } from '../session';
import { c } from '../theme';
import { Button, Group, Heading, Muted, Note, Row } from './kit';

import { clock } from './Approvals';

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
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (v.linked) void load();
  }, [v.linked, load]);
  const scheduled = v.proposals.filter((p: Proposal) => p.status === 'scheduled');
  const jobs: any[] = v.snapshot?.jobs || [];
  return (
    <ScrollView refreshControl={<RefreshControl refreshing={refreshing} tintColor={c.accent} onRefresh={() => { setRefreshing(true); void Promise.all([load(), session.loadProposals()]).finally(() => setRefreshing(false)); }} />} contentContainerStyle={{ padding: 16, paddingTop: 0, paddingBottom: 32 }}>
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
            // The daemon's line starts with its time ("14:02 " or "05-01 14:02 "): show that at the right.
            const m = /^((?:\d\d-\d\d )?\d\d:\d\d) (.*)$/s.exec(item.line);
            return (
              <Row key={i} icon="activity" iconColor={tool ? c.muted : c.text} title={clean(m ? m[2] : item.line)} titleColor={tool ? c.muted : c.text}
                trailing={m ? <Muted>{m[1]}</Muted> : undefined} />
            );
          })}
        </Group>
      )}
      {next ? <View style={{ marginTop: 12 }}><Button title="Older" onPress={() => void load(next)} /></View> : entries.length === 0 && !note ? <Muted style={{ marginLeft: 16 }}>nothing in the last 24 hours</Muted> : null}
    </ScrollView>
  );
}
