import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { blocks, Block, Span } from '../markdown';
import { c, font, mono, radius, type } from '../theme';
import { Icon } from './icons';
import { ring } from './kit';

const host = (url: string) => url.replace(/^https?:\/\//, '').split(/[/?#]/)[0];

/** Line breaking for shown text: Korean breaks between words, not inside one (web keep-all, iOS hangul-word); a long unbroken run still wraps. */
export const wraps = Platform.OS === 'web' ? ({ wordBreak: 'keep-all', overflowWrap: 'anywhere' } as object) : null;
export const hangul = { lineBreakStrategyIOS: 'hangul-word' as const };
const HYPHENED = /(\S*\w-\w\S*)/;
/** A short hyphenated token (`INV-2207`, `test-model`) never splits at its hyphen: kept on one line (web), or a no-break hyphen (native). */
export function unbroken(text: string): React.ReactNode {
  if (!text.includes('-')) return text;
  return text.split(HYPHENED).map((part, i) => {
    if (i % 2 === 0 || part.length > 24) return part;
    return Platform.OS === 'web' ? <Text key={i} style={{ whiteSpace: 'nowrap' } as object}>{part}</Text> : part.replace(/-/g, '\u2011');
  });
}
const body = { ...type.reply, color: c.text, ...wraps };

function Spans({ spans, style }: { spans: Span[]; style?: object }) {
  return (
    <Text style={[body, style]} selectable {...hangul}>
      {spans.map((sp, i) => {
        if (sp.t === 'code') {
          // Short spans use no-break spaces so a span never splits across lines (no padding spaces).
          const text = sp.text.length <= 24 ? sp.text.replace(/ /g, ' ') : sp.text;
          return (
            <Text key={i} style={[{ fontFamily: mono, fontWeight: '400', fontSize: 15, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 4 }, Platform.OS === 'web' ? { paddingHorizontal: 3 } : null]}>
              {text}
            </Text>
          );
        }
        if (sp.t === 'bold') return <Text key={i} style={[font('600'), { color: c.strong }]}>{unbroken(sp.text)}</Text>;
        if (sp.t === 'italic') return <Text key={i} style={{ fontStyle: 'italic' }}>{unbroken(sp.text)}</Text>;
        if (sp.t === 'strike') return <Text key={i} style={{ textDecorationLine: 'line-through' }}>{unbroken(sp.text)}</Text>;
        if (sp.t === 'link') {
          return (
            <React.Fragment key={i}>
              <Text
                accessibilityRole="link"
                style={{ color: c.accent, textDecorationLine: 'underline', textDecorationStyle: 'dotted', textDecorationColor: c.accent }}
                onPress={() => void Linking.openURL(sp.href!)}
              >
                {sp.text}
              </Text>
              {/* A label can name another site than its link opens: show where it goes (outside the link, so not underlined). */}
              {sp.text === sp.href ? null : <Text style={{ color: c.muted }}>{` (${host(sp.href!)})`}</Text>}
            </React.Fragment>
          );
        }
        return <Text key={i}>{unbroken(sp.text)}</Text>;
      })}
    </Text>
  );
}

const IND = 28; // hanging indent: marker column width, dp

function Bullet({ level, n, w = IND }: { level: number; n?: number; w?: number }) {
  const box = { width: w, height: body.lineHeight, justifyContent: 'center' as const, alignItems: 'flex-start' as const };
  if (n !== undefined) return <View style={box}><Text style={[body, { color: c.muted, fontVariant: ['tabular-nums'] }]}>{`${n}.`}</Text></View>;
  // Level 0: a 6 dp filled dot; deeper: a 7 dp ring. Both 3 dp in from the text edge, centred on the first line.
  const ring = level === 0 ? { width: 6, height: 6, backgroundColor: c.text, marginLeft: 4 } : { width: 7, height: 7, borderWidth: 1.5, borderColor: c.text };
  return <View style={box}><View style={[{ borderRadius: 4, marginLeft: 3 }, ring]} /></View>;
}

// Columns share the reply's width equally (so every row's cells line up); past 120 each, the table scrolls sideways.
function Table({ head, rows }: { head: Span[][]; rows: Span[][][] }) {
  const [w, setW] = useState(0); // the reply column's width, measured: a sideways scroll has no width to fill by itself
  const cell = (spans: Span[], j: number, bold: boolean) => (
    <View key={j} style={{ flex: 1, minWidth: 120, paddingVertical: 8, paddingLeft: j ? 12 : 0, paddingRight: 12 }}>
      <Spans spans={spans} style={{ ...type.small, ...(bold ? { ...font('600'), color: c.strong } : null) }} />
    </View>
  );
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} onLayout={(e) => setW(e.nativeEvent.layout.width)}>
      {/* A light grid: no box and no vertical rules, the header underlined, hairlines between rows; text on the reply's edge. */}
      <View style={{ width: Math.max(w, head.length * 120) }}>
        <View style={{ flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: c.line }}>{head.map((h, j) => cell(h, j, true))}</View>
        {rows.map((r, i) => (
          <View key={i} style={{ flexDirection: 'row', borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderTopColor: c.line }}>{r.map((x, j) => cell(x, j, false))}</View>
        ))}
      </View>
    </ScrollView>
  );
}

function Item({ b, i, last }: { b: Block; i: number; last: boolean }) {
  switch (b.t) {
    case 'prose':
      return <Spans spans={b.spans} />;
    // Container gap is 14: +8 above makes 22 above a heading; -8 below makes 6 below it.
    case 'heading':
      return <Spans spans={b.spans} style={{ ...(b.level === 1 ? type.headline : b.level === 2 ? type.h2 : type.h3), color: c.strong, marginTop: i === 0 ? 0 : 8, marginBottom: last ? 0 : -8 }} />;
    case 'list': {
      // `10.` does not fit the 28 column: a list that counts past 9 gets a wider one.
      const w = b.items.some((it) => (it.n ?? 0) >= 10) ? 36 : IND;
      return (
        <View style={{ gap: 8 }}>
          {b.items.map((it, k) => (
            <View key={k} style={{ flexDirection: 'row', paddingLeft: it.level * IND }}>
              <Bullet level={it.level} n={it.n} w={w} />
              <View style={{ flex: 1 }}><Spans spans={it.spans} /></View>
            </View>
          ))}
        </View>
      );
    }
    case 'quote':
      return (
        <View style={{ borderLeftWidth: 3, borderLeftColor: c.raised, paddingLeft: 14 }}>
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
    <View style={{ backgroundColor: c.panel, borderRadius: radius.md, overflow: 'hidden' }}>
      <ScrollView horizontal contentContainerStyle={{ paddingVertical: 14, paddingLeft: 16, paddingRight: 48 }}>
        <Text selectable style={{ color: c.text, fontFamily: mono, fontSize: 14, lineHeight: 21 }}>{text}</Text>
      </ScrollView>
      {/* The right 48 is the block's own fill, so code scrolled sideways passes under the button. */}
      <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, width: 48, backgroundColor: c.panel }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy code"
          onPress={copy}
          style={(st) => [{ position: 'absolute', top: 4, right: 4, width: 40, height: 40, borderRadius: 20, backgroundColor: st.pressed ? c.pressed : 'transparent', alignItems: 'center', justifyContent: 'center' }, ring(st)]}
        >
          <Icon name={copied ? 'check' : 'copy'} size={16} color={c.muted} />
        </Pressable>
      </View>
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
    <View style={{ gap: 14 }}>
      {bs.map((b, i) => <Item key={i} b={b} i={i} last={i === bs.length - 1} />)}
    </View>
  );
}
