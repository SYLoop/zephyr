import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { blocks, Block, Span } from '../markdown';
import { c, mono, type } from '../theme';
import { Icon } from './icons';

const host = (url: string) => url.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
const body = { ...type.body, color: c.text };

function Spans({ spans, style }: { spans: Span[]; style?: object }) {
  return (
    <Text style={[body, style]} selectable>
      {spans.map((sp, i) => {
        if (sp.t === 'code') {
          // Short spans use no-break spaces so a span never splits across lines (no padding spaces).
          const text = sp.text.length <= 24 ? sp.text.replace(/ /g, ' ') : sp.text;
          return (
            <Text key={i} style={[{ fontFamily: mono, fontSize: 15, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 4 }, Platform.OS === 'web' ? { paddingHorizontal: 3 } : null]}>
              {text}
            </Text>
          );
        }
        if (sp.t === 'bold') return <Text key={i} style={{ fontWeight: '600' }}>{sp.text}</Text>;
        if (sp.t === 'italic') return <Text key={i} style={{ fontStyle: 'italic' }}>{sp.text}</Text>;
        if (sp.t === 'strike') return <Text key={i} style={{ textDecorationLine: 'line-through' }}>{sp.text}</Text>;
        if (sp.t === 'link') {
          return (
            <Text
              key={i}
              accessibilityRole="link"
              style={{ color: c.accent, textDecorationLine: 'underline', textDecorationStyle: 'dotted', textDecorationColor: c.accent }}
              onPress={() => void Linking.openURL(sp.href!)}
            >
              {sp.text}
              {/* A label can name another site than its link opens: show where it goes. */}
              {sp.text === sp.href ? null : <Text style={{ color: c.muted, textDecorationLine: 'none' }}>{` (${host(sp.href!)})`}</Text>}
            </Text>
          );
        }
        return <Text key={i}>{sp.text}</Text>;
      })}
    </Text>
  );
}

const IND = 24; // hanging indent: marker column width, dp

function Bullet({ level, n }: { level: number; n?: number }) {
  const box = { width: IND, height: body.lineHeight, justifyContent: 'center' as const, alignItems: 'flex-start' as const };
  if (n !== undefined) return <View style={box}><Text style={body}>{`${n}.`}</Text></View>;
  const ring = level === 0 ? { borderWidth: 1.5, borderColor: c.text } : { backgroundColor: c.text };
  return <View style={box}><View style={[{ width: level === 0 ? 6 : 4, height: level === 0 ? 6 : 4, borderRadius: 3 }, ring]} /></View>;
}

function Table({ head, rows }: { head: Span[][]; rows: Span[][][] }) {
  const cell = (spans: Span[], j: number, bold: boolean) => (
    <View key={j} style={{ minWidth: 96, maxWidth: 220, paddingVertical: 6, paddingHorizontal: 10 }}>
      <Spans spans={spans} style={{ ...type.small, ...(bold ? { fontWeight: '600' } : null) }} />
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={{ borderColor: c.line, borderWidth: 1, borderRadius: 12, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', backgroundColor: c.panel }}>{head.map((h, j) => cell(h, j, true))}</View>
        {rows.map((r, i) => (
          <View key={i} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.line }}>{r.map((x, j) => cell(x, j, false))}</View>
        ))}
      </View>
    </ScrollView>
  );
}

function Item({ b, i, last }: { b: Block; i: number; last: boolean }) {
  switch (b.t) {
    case 'prose':
      return <Spans spans={b.spans} />;
    // Container gap is 12: 4 above makes 16 above the heading; -8 below makes 4 below it.
    case 'heading':
      return <Spans spans={b.spans} style={{ ...(b.level === 1 ? type.h1 : type.h2), ...(b.level === 3 ? { fontSize: 17, lineHeight: 26 } : null), fontWeight: '700', marginTop: i === 0 ? 0 : 4, marginBottom: last ? 0 : -8 }} />;
    case 'list':
      return (
        <View style={{ gap: 8 }}>
          {b.items.map((it, k) => (
            <View key={k} style={{ flexDirection: 'row', paddingLeft: it.level * IND }}>
              <Bullet level={it.level} n={it.n} />
              <View style={{ flex: 1 }}><Spans spans={it.spans} /></View>
            </View>
          ))}
        </View>
      );
    case 'quote':
      return (
        <View style={{ borderLeftWidth: 3, borderLeftColor: c.line, paddingLeft: 12 }}>
          <Spans spans={b.spans} style={{ color: c.muted }} />
        </View>
      );
    case 'rule':
      return <View style={{ height: 1, backgroundColor: c.line }} />;
    case 'table':
      return <Table head={b.head} rows={b.rows} />;
    case 'code':
      return <CodeBlock text={b.text} />;
  }
}

/** A fenced block: the code scrolls sideways, the copy button stays in the corner. */
function CodeBlock({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await Clipboard.setStringAsync(text);
    } catch {
      return; // nothing was copied, so nothing to confirm
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <View style={{ backgroundColor: c.panel, borderRadius: 12, overflow: 'hidden' }}>
      <ScrollView horizontal contentContainerStyle={{ padding: 12, paddingRight: 40 }}>
        <Text selectable style={{ color: c.text, fontFamily: mono, fontSize: 14 }}>{text}</Text>
      </ScrollView>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Copy code"
        onPress={copy}
        style={{ position: 'absolute', top: 6, right: 6, width: 32, height: 32, borderRadius: 16, backgroundColor: `${c.raised}e6`, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon name={copied ? 'check' : 'copy'} size={16} color={c.muted} />
      </Pressable>
      {copied ? (
        <Text accessibilityLiveRegion="polite" style={{ position: 'absolute', width: 1, height: 1, opacity: 0, overflow: 'hidden' }}>Copied</Text>
      ) : null}
    </View>
  );
}

/** Agent text: headings, lists, quotes, rules, tables, code and inline styles. Never HTML. */
export function Markdown({ text }: { text: string }) {
  const bs = blocks(text);
  return (
    <View style={{ gap: 12 }}>
      {bs.map((b, i) => <Item key={i} b={b} i={i} last={i === bs.length - 1} />)}
    </View>
  );
}
