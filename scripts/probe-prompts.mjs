// Verify the two general-purpose models translate correctly with the plugin's
// prompt template + enable_thinking:false (expect a Chinese translation, no
// reasoning chunks).

const apiKey = process.env.DASHSCOPE_API_KEY;
if (!apiKey) {
  console.error('FAIL: set DASHSCOPE_API_KEY');
  process.exit(2);
}

const BASE = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const SAMPLE =
  'The price of a decision is a counterfactual: the difference between what the code costs and what it would cost under a different decision.';
const TEMPLATE =
  '你是一名专业的学术翻译。请将下面的文本翻译成{targetLang}。要求：术语准确、表达符合学术写作习惯；方法名、模型名和专有名词保留英文原文；数字、公式与引用标记保持原样。只输出译文本身，不要添加解释或前后缀：\n\n{text}';
const prompt = TEMPLATE.replaceAll('{targetLang}', '中文').replaceAll('{text}', SAMPLE);

const models = ['qwen3.8-flash', 'deepseek-v4.1-flash'];

for (const model of models) {
  try {
    const res = await fetch(BASE + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        stream: true,
        temperature: 0.2,
        enable_thinking: false,
      }),
    });
    if (!res.ok) {
      const t = await res.text();
      console.log(`### ${model} -> ${res.status}: ${t.slice(0, 170).replace(/\s+/g, ' ')}`);
      continue;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';
    let reasoning = 0;
    for (;;) {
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
        } catch {}
      }
    }
    console.log(`### ${model} -> 200 | reasoning chunks: ${reasoning} | translation: ${content.slice(0, 130)}`);
  } catch (err) {
    console.log(`### ${model} -> NETWORK ERROR: ${String(err)}`);
  }
}
