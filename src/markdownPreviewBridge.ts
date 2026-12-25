import type { TranslateBootstrap } from './messages/protocol';

// Shared constants and pure protocol helpers between the extension host and
// the script injected into VS Code's built-in Markdown preview. Keep this file
// free of `vscode` and Node runtime imports: it is bundled into the browser
// webview script as well.

export const PREVIEW_SCRIPT_FILENAME = 'markdownPreview.js';
export const PREVIEW_CONFIG_FILENAME = 'markdown-preview-config.js';
export const PREVIEW_CONFIG_CALLBACK = '__magicPdfPreviewConfig';
export const PREVIEW_EVENT_PATH = '/e';

/**
 * Hard per-request text cap. Even CJK text percent-encoded (~9 bytes/char)
 * stays well inside the HTTP server's maxHeaderSize.
 */
export const MAX_PREVIEW_TEXT_CHARS = 6000;

export type MarkdownPreviewSettings = TranslateBootstrap;

export interface MarkdownPreviewConfig {
  port: number;
  token: string;
  /** Incremented by the host when the sidebar asks previews to clear pending fragments. */
  clearSeq: number;
  settings: MarkdownPreviewSettings;
}

export type PreviewBridgeEvent =
  | { kind: 'translate'; previewId: string; seq: number; text: string; docLabel?: string }
  | { kind: 'pending'; previewId: string; seq: number; fragmentCount: number }
  | { kind: 'pendingCleared'; previewId: string; seq: number };

export type ParsedPreviewRequest = { ok: true; event: PreviewBridgeEvent } | { ok: false; status: number };

/** Builds the JavaScript resource polled by preview scripts to learn port/token/settings. */
export function buildPreviewConfigScript(config: MarkdownPreviewConfig): string {
  // Escape `<` so a value can never close a surrounding script tag.
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  return `globalThis.${PREVIEW_CONFIG_CALLBACK} && globalThis.${PREVIEW_CONFIG_CALLBACK}(${json});\n`;
}

function parseUnsignedInt(value: string | null, max: number): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) return undefined;
  return n;
}

function toBasename(label: string): string {
  const base = label.split(/[\\/]/).pop()?.trim() ?? '';
  return base.slice(0, 200);
}

/**
 * Validates a webview → host event arriving as an HTTP GET query string on
 * the loopback server. `URLSearchParams` decodes `+` as space and percent-encoding
 * symmetrically with the preview's `URLSearchParams.set`.
 */
export function parsePreviewRequest(requestUrl: string, expectedToken: string): ParsedPreviewRequest {
  let url: URL;
  try {
    url = new URL(requestUrl, 'http://127.0.0.1');
  } catch {
    return { ok: false, status: 400 };
  }
  if (url.pathname !== PREVIEW_EVENT_PATH) return { ok: false, status: 404 };

  const params = url.searchParams;
  if (!expectedToken || params.get('token') !== expectedToken) return { ok: false, status: 403 };

  const previewId = params.get('previewId') ?? '';
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(previewId)) return { ok: false, status: 400 };

  const seq = parseUnsignedInt(params.get('seq'), Number.MAX_SAFE_INTEGER);
  if (seq === undefined) return { ok: false, status: 400 };

  switch (params.get('kind')) {
    case 'translate': {
      const text = (params.get('text') ?? '').trim();
      if (!text || text.length > MAX_PREVIEW_TEXT_CHARS) return { ok: false, status: 400 };
      const rawLabel = params.get('label');
      const docLabel = rawLabel ? toBasename(rawLabel) : undefined;
      return { ok: true, event: { kind: 'translate', previewId, seq, text, ...(docLabel ? { docLabel } : {}) } };
    }
    case 'pending': {
      const count = parseUnsignedInt(params.get('count'), 10000);
      if (count === undefined) return { ok: false, status: 400 };
      return { ok: true, event: { kind: 'pending', previewId, seq, fragmentCount: count } };
    }
    case 'pendingCleared':
      return { ok: true, event: { kind: 'pendingCleared', previewId, seq } };
    default:
      return { ok: false, status: 400 };
  }
}
