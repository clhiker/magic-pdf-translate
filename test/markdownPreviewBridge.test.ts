import { describe, expect, it } from 'vitest';
import {
  MAX_PREVIEW_TEXT_CHARS,
  PREVIEW_EVENT_PATH,
  buildPreviewConfigScript,
  parsePreviewRequest,
} from '../src/markdownPreviewBridge';

const TOKEN = 'test-token';

function eventUrl(fields: Record<string, string | number>): string {
  const params = new URLSearchParams();
  params.set('token', TOKEN);
  params.set('previewId', 'pv_123');
  params.set('seq', '1');
  for (const [k, v] of Object.entries(fields)) params.set(k, String(v));
  return `${PREVIEW_EVENT_PATH}?${params.toString()}`;
}

describe('markdown preview bridge', () => {
  it('serializes config into a callback script without unescaped tags', () => {
    const script = buildPreviewConfigScript({
      port: 12345,
      token: TOKEN,
      clearSeq: 0,
      settings: { enabled: true, autoDelayMs: 600, concatKey: 'cmd' },
    });
    expect(script).toContain('globalThis.__magicPdfPreviewConfig(');
    expect(script).not.toContain('</script>');
  });

  it('round-trips multiline CJK / English selection text with spaces and plus signs', () => {
    const text = '  HashSet addAll 与合并优化 + 性能  \n第二行  ';
    const result = parsePreviewRequest(eventUrl({ kind: 'translate', text, label: '/example/docs/README.md' }), TOKEN);
    expect(result.ok).toBe(true);
    if (result.ok && result.event.kind === 'translate') {
      expect(result.event.text).toBe('HashSet addAll 与合并优化 + 性能  \n第二行');
      expect(result.event.docLabel).toBe('README.md');
      expect(result.event.seq).toBe(1);
      expect(result.event.previewId).toBe('pv_123');
    } else {
      throw new Error('expected translate event');
    }
  });

  it('parses pending and pendingCleared events', () => {
    const pending = parsePreviewRequest(eventUrl({ kind: 'pending', count: 3 }), TOKEN);
    expect(pending).toEqual({
      ok: true,
      event: { kind: 'pending', previewId: 'pv_123', seq: 1, fragmentCount: 3 },
    });
    const cleared = parsePreviewRequest(eventUrl({ kind: 'pendingCleared' }), TOKEN);
    expect(cleared).toEqual({
      ok: true,
      event: { kind: 'pendingCleared', previewId: 'pv_123', seq: 1 },
    });
  });

  it('rejects wrong token, foreign paths, oversized text and malformed params', () => {
    expect(parsePreviewRequest(eventUrl({ kind: 'translate', text: 'hi' }).replace(TOKEN, 'bad'), TOKEN)).toEqual({
      ok: false,
      status: 403,
    });
    expect(parsePreviewRequest('/other?' + eventUrl({ kind: 'pending', count: 1 }).split('?')[1], TOKEN)).toEqual({
      ok: false,
      status: 404,
    });
    expect(
      parsePreviewRequest(eventUrl({ kind: 'translate', text: 'x'.repeat(MAX_PREVIEW_TEXT_CHARS + 1) }), TOKEN).ok
    ).toBe(false);
    expect(parsePreviewRequest(eventUrl({ kind: 'translate', text: '   ' }), TOKEN).ok).toBe(false);
    expect(parsePreviewRequest(eventUrl({ kind: 'pending', count: -1 }), TOKEN).ok).toBe(false);
    expect(parsePreviewRequest(eventUrl({ kind: 'bogus' }), TOKEN).ok).toBe(false);
  });
});
