// The model calls of the persona run: one place for the client, the cost meter and the caps.
// The key comes only from ANTHROPIC_API_KEY (read by the SDK itself; never printed or written).
// With dryRun, no client is made and each call's `dry()` answers instead (canned replies), so the
// whole run is testable offline against the real server.
import Anthropic from '@anthropic-ai/sdk';

export const MODELS = { actor: 'claude-sonnet-5-5', judge: 'claude-fable-5-2' };
// USD per million tokens (input, output, cache read, cache write 5 min).
const PRICE = {
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-fable-5-2': [8, 40, 0.2, 10],
};

export class BudgetExceeded extends Error {}

export function makeLlm({ dryRun, maxUsd, maxTokens }) {
  const client = dryRun ? null : new Anthropic({ maxRetries: 3 });
  const meter = { calls: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, usd: 0, by_model: {} };

  function account(model, u) {
    const p = PRICE[model] || PRICE['claude-fable-5-2'];
    const usd = ((u.input_tokens || 0) * p[0] + (u.output_tokens || 0) * p[1] +
      (u.cache_read_input_tokens || 0) * p[2] + (u.cache_creation_input_tokens || 0) * p[3]) / 1e6;
    meter.calls++;
    meter.input += u.input_tokens || 0;
    meter.output += u.output_tokens || 0;
    meter.cache_read += u.cache_read_input_tokens || 0;
    meter.cache_write += u.cache_creation_input_tokens || 0;
    meter.usd += usd;
    const m = (meter.by_model[model] ||= { calls: 0, usd: 0 });
    m.calls++;
    m.usd += usd;
  }

  // One request. `schema`: a JSON schema the reply must follow (structured outputs); the parsed
  // object comes back as `json`. `history` is appended in place with the assistant's full content,
  // so a multi-turn role keeps its thinking blocks as the API wants them.
  async function call({ role, model, system, history, schema, effort, maxOut, dry }) {
    if (meter.usd >= maxUsd) throw new BudgetExceeded(`cost cap reached ($${meter.usd.toFixed(2)} of $${maxUsd})`);
    const max_tokens = Math.min(maxOut || maxTokens, maxTokens);
    let content, json, text;
    if (dryRun) {
      ({ json, text } = dry());
      content = [{ type: 'text', text: text ?? JSON.stringify(json) }];
      account(model, { input_tokens: 0, output_tokens: 0 });
    } else {
      const res = await client.beta.messages.create({
        model,
        max_tokens,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        cache_control: { type: 'ephemeral' },
        system,
        messages: history,
        output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
      });
      account(model, res.usage);
      if (res.stop_reason === 'refusal') throw new Error(`${role}: the model declined (${res.stop_details?.category ?? 'no category'})`);
      if (res.stop_reason === 'max_tokens') throw new Error(`${role}: hit max_tokens (${max_tokens}); raise --max-tokens`);
      content = res.content;
      text = content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (schema) json = JSON.parse(text);
    }
    history.push({ role: 'assistant', content });
    return { json, text };
  }

  return { call, meter };
}
