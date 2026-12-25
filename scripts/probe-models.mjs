// Probe candidate models on Bailian's OpenAI-compatible endpoint:
// list the account's models, then test each candidate with stream + no thinking.

const apiKey = process.env.DASHSCOPE_API_KEY;
if (!apiKey) {
  console.error('FAIL: set DASHSCOPE_API_KEY');
  process.exit(2);
}

const BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const SAMPLE = 'The price of a decision is a counterfactual: the difference between what the code costs and what it would cost under a different decision.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) the account's model list, filtered to interesting families
let ids = [];
try {
  const res = await fetch(BASE + '/models', { headers: { Authorization: `Bearer ${apiKey}` } });
  const json = await res.json();
  ids = (json.data ?? []).map((m) => m.id);
  console.log(`total models: ${ids.length}`);
  console.log('flash/deepseek/mt ids:', ids.filter((id) => /flash|deepseek|mt-/i.test(id)).join(', '));
} catch (err) {
  console.log(`model list failed: ${String(err)}`);
}
await sleep(300);

// 2) candidates: the user's names + close matches from the list
const wanted = ['qwen3.8-flash', 'DeepSeek-flash'];
const fromList = ids.filter((id) => /flash/i.test(id) && /^(qwen|deepseek)/i.test(id));
const candidates = [...new Set([...wanted, ...fromList])];
console.log(`candidates to probe: ${candidates.join(', ')}\n`);

async function probe(model) {
  try {
    const res = await fetch(BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: SAMPLE }],
        stream: true,
        enable_thinking: false,
      }),
    });
    if (!res.ok) {
      const t = await res.text();
      console.log(`### ${model} -> ${res.status}: ${t.slice(0, 170).replace(/\s+/g, ' ')}`);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';
    let reasoning = 0;
    let chunks = 0;
    while (chunks < 10) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const delta = JSON.parse(payload).choices?.[0]?.delta;
          if (delta?.content) content += delta.content;
          if (delta?.reasoning_content) reasoning += 1;
          chunks += 1;
        } catch {}
      }
    }
    void reader.cancel().catch(() => {});
    console.log(`### ${model} -> 200 stream ok | content: ${content.slice(0, 90) || '(none yet)'} | reasoning chunks: ${reasoning}`);
  } catch (err) {
    console.log(`### ${model} -> NETWORK ERROR: ${String(err)}`);
  }
}

for (const model of candidates) {
  await probe(model);
  await sleep(500);
}
