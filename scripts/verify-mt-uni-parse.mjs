// Verify the exact parsing path used by TranslationService.fetchMtUni against
// the live qwen-mt-uni response. Key comes from DASHSCOPE_API_KEY env only.

const apiKey = process.env.DASHSCOPE_API_KEY;
if (!apiKey) {
  console.error('FAIL: set DASHSCOPE_API_KEY');
  process.exit(2);
}

const SAMPLE =
  'The price of a decision is a counterfactual: the difference between what the code costs and what it would cost under a different decision.';

const res = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
  body: JSON.stringify({ model: 'qwen-mt-uni', input: { source_texts: SAMPLE, target_lang: 'zh' } }),
});
const raw = await res.text();
const json = JSON.parse(raw);
console.log(`http ${res.status} | top-level keys: ${Object.keys(json).join(',')}`);

// ---- same logic as fetchMtUni after the fix ----
const envelope = json.output ?? json;
const failed =
  json.error != null ||
  json.code != null ||
  (typeof envelope.Code === 'number' && envelope.Code !== 200) ||
  envelope.Success === false;
const translated = failed ? undefined : envelope.Data?.TranslatedTexts;
const content = Array.isArray(translated) ? translated.join('\n') : translated;

console.log(`failed: ${failed}`);
console.log(`translation: ${(content ?? '(none)').slice(0, 150)}`);
