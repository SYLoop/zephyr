import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { clean } from '../markdown';
import { said } from '../api';
import { session } from '../session';
import { c, type } from '../theme';
import { Note, Sheet, SheetRow } from './kit';
import { shortModel } from './Chat';
import { useArrows } from './Menu';

/** A model's row: its short name as the title, the whole id under it when they differ; named by the whole id. */
const props = (m: string) => {
  const id = clean(m);
  const short = shortModel(id);
  return { title: short, sub: short === id ? undefined : id, label: id };
};

type Account = { name: string | null; model: string | null; models: string[] };

/** A bottom sheet of each account's models; a tap sends `/model PROVIDER/MODEL` (applies after the current reply). */
export function ModelSheet({ open, current, busy, onClose }: { open: boolean; current?: string; busy?: boolean; onClose: () => void }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [err, setErr] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const group = useRef<View>(null);
  useArrows(open, group, 'radio');
  useEffect(() => {
    if (!open) return;
    let live = true;
    setAccounts(null);
    setErr('');
    setChosen(null);
    session
      .rpc('zephyr.models')
      .then((r) => live && setAccounts(r?.accounts || []))
      .catch((e) => live && setErr(clean(said(e)) || 'Could not load models.'));
    return () => {
      live = false;
    };
  }, [open]);
  const pick = (m: string) => {
    if (chosen) return;
    setChosen(m);
    setErr('');
    const fail = (e?: unknown) => { setChosen(null); setErr((e ? clean(said(e)) : '') || 'Could not change the model.'); };
    session.send('/model ' + m).then(
      // send() resolves false (and posts a notice) rather than throwing.
      (ok) => (ok ? void setTimeout(onClose, 600) : fail()),
      fail,
    );
  };
  const listed = accounts?.some((a) => a.models.includes(current || ''));
  return (
    <Sheet open={open} onClose={onClose} title="Model" closeLabel="Close model sheet" sub={busy ? 'Applies after the current reply.' : undefined}>
      {!accounts && !err && <ActivityIndicator accessibilityLabel="loading models" color={c.muted} style={{ height: 52 }} />}
      <Note style={{ paddingHorizontal: 24, marginVertical: 12 }}>{err}</Note>
      {/* One radio group over every account's models; arrows move between them (useArrows). */}
      {accounts && (
        <View ref={group} accessibilityRole="radiogroup" aria-label="Model">
          {/* The current model when no account lists it (set by hand, or a list that changed): first, checked. */}
          {!!current && !listed && <SheetRow role="radio" {...props(current)} selected={!chosen || chosen === current} onPress={() => pick(current)} />}
          {accounts.map((a, i) => (
            <View key={i}>
              {accounts.length > 1 && !!a.name && <Text style={[type.section, { color: c.muted, paddingHorizontal: 24, paddingTop: 16, paddingBottom: 4 }]}>{clean(a.name)}</Text>}
              {a.models.map((m) => (
                <SheetRow key={m} role="radio" {...props(m)} selected={chosen ? m === chosen : m === current} onPress={() => pick(m)} />
              ))}
            </View>
          ))}
        </View>
      )}
    </Sheet>
  );
}
