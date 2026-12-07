import React from 'react';
import { Linking, Text, View } from 'react-native';
import { blocks, Span } from '../markdown';
import { c, mono } from '../theme';
import { s } from './kit';

const host = (url: string) => url.replace(/^https?:\/\//, '').split(/[/?#]/)[0];

function Spans({ spans }: { spans: Span[] }) {
  return (
    <Text style={s.text} selectable>
      {spans.map((sp, i) => {
        if (sp.t === 'code') return <Text key={i} style={{ fontFamily: mono, backgroundColor: c.panel }}>{sp.text}</Text>;
        if (sp.t === 'bold') return <Text key={i} style={{ fontWeight: '700' }}>{sp.text}</Text>;
        if (sp.t === 'link') {
          return (
            <Text key={i} accessibilityRole="link" style={{ color: c.accent, textDecorationLine: 'underline' }} onPress={() => void Linking.openURL(sp.href!)}>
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

/** Agent text: prose with `code`, **bold** and links, and fenced code in a scrollable box. Never HTML. */
export function Markdown({ text }: { text: string }) {
  return (
    <View style={{ gap: 8 }}>
      {blocks(text).map((b, i) =>
        b.t === 'prose' ? (
          <Spans key={i} spans={b.spans} />
        ) : (
          <View key={i} style={{ backgroundColor: c.panel, borderColor: c.line, borderWidth: 1, borderRadius: 8, padding: 10 }}>
            <Text selectable style={{ color: c.text, fontFamily: mono, fontSize: 14 }}>{b.text}</Text>
          </View>
        ),
      )}
    </View>
  );
}
