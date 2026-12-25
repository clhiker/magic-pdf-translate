// Selection translation inside VS Code's built-in Markdown preview. Loaded via
// the official `markdown.previewScripts` contribution, so it runs with the
// preview's own CSP nonce and shares the preview DOM (including re-rendered
// `.markdown-body` content after live edits).
//
// Communication goes over a tiny loopback channel (see markdownPreviewTranslate.ts):
// config is read from a sibling JS resource with our nonce; events are sent as
// `<script nonce src="http://127.0.0.1:...">` requests. We never call
// `acquireVsCodeApi()` because it belongs to the built-in Markdown extension.

import {
  MAX_PREVIEW_TEXT_CHARS,
  PREVIEW_CONFIG_FILENAME,
  PREVIEW_SCRIPT_FILENAME,
  type MarkdownPreviewConfig,
  type MarkdownPreviewSettings,
} from '../markdownPreviewBridge';

declare global {
  interface Window {
    __magicPdfMarkdownPreviewLoaded?: boolean;
    __magicPdfPreviewConfig?: (config: MarkdownPreviewConfig) => void;
  }
}

const MAX_AUTO_CHARS = 1200;

function boot(): void {
  if (window.__magicPdfMarkdownPreviewLoaded) return;
  window.__magicPdfMarkdownPreviewLoaded = true;

  let settings: MarkdownPreviewSettings = { enabled: true, autoDelayMs: 600, concatKey: 'cmd' };
  let bridge: { port: number; token: string } | undefined;
  let lastClearSeq: number | undefined;
  let fragments: string[] = [];
  let lastRequestedText = '';
  let timer: number | undefined;
  let concatDownAtMouseDown = false;
  let configInFlight = false;
  let configTimer: number | undefined;
  let onConfigLoaded: (() => void) | undefined;
  const previewId = `${Math.random().toString(36).slice(2, 10)}_${Date.now().toString(36)}`;
  let seq = 0;

  const nonce = ((): string => {
    const el = document.querySelector<HTMLScriptElement>('script[nonce]');
    return el?.nonce || el?.getAttribute('nonce') || '';
  })();

  const clearTimer = (): void => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  const clearLocalFragments = (): void => {
    clearTimer();
    fragments = [];
    lastRequestedText = '';
  };

  const isConcatKey = (event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'altKey'>): boolean => {
    switch (settings.concatKey) {
      case 'ctrl':
        return event.ctrlKey;
      case 'cmd':
        return event.metaKey;
      case 'alt':
        return event.altKey;
      default:
        return false;
    }
  };

  const pendingText = (): string => fragments.join('\n\n');

  const findConfigUrl = (): string | undefined => {
    for (const el of Array.from(document.querySelectorAll('script[src]'))) {
      const src = (el as HTMLScriptElement).src;
      if (src.includes(PREVIEW_SCRIPT_FILENAME)) {
        try {
          const u = new URL(src);
          u.pathname = u.pathname.slice(0, u.pathname.lastIndexOf(PREVIEW_SCRIPT_FILENAME)) + PREVIEW_CONFIG_FILENAME;
          u.search = '';
          u.hash = '';
          return u.toString();
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  };

  const loadNonceScript = (src: string, onDone?: () => void): void => {
    if (!nonce) {
      onDone?.();
      return;
    }
    const script = document.createElement('script');
    script.nonce = nonce;
    script.async = true;
    script.src = src;
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(guard);
      script.remove();
      onDone?.();
    };
    const guard = window.setTimeout(finish, 5000);
    script.addEventListener('load', finish);
    script.addEventListener('error', finish);
    (document.head || document.documentElement).appendChild(script);
  };

  const applyConfig = (config: MarkdownPreviewConfig): void => {
    if (!config || typeof config.port !== 'number' || typeof config.token !== 'string') return;
    bridge = { port: config.port, token: config.token };
    settings = config.settings;
    if (lastClearSeq !== undefined && config.clearSeq !== lastClearSeq) {
      clearLocalFragments();
    }
    lastClearSeq = config.clearSeq;
    if (!settings.enabled) clearTimer();
  };

  window.__magicPdfPreviewConfig = (config: MarkdownPreviewConfig) => {
    applyConfig(config);
    onConfigLoaded?.();
  };

  const scheduleConfigLoad = (delayMs: number): void => {
    if (configTimer !== undefined) window.clearTimeout(configTimer);
    configTimer = window.setTimeout(() => {
      configTimer = undefined;
      loadConfig();
    }, delayMs);
  };

  const loadConfig = (): void => {
    if (configInFlight) return;
    const baseUrl = findConfigUrl();
    if (!baseUrl || !nonce) {
      scheduleConfigLoad(800);
      return;
    }
    configInFlight = true;
    let applied = false;
    onConfigLoaded = () => {
      applied = true;
    };
    loadNonceScript(`${baseUrl}?t=${Date.now()}`, () => {
      onConfigLoaded = undefined;
      configInFlight = false;
      // Until connected poll briskly; afterwards keep settings warm while visible.
      if (!applied || document.visibilityState === 'visible') {
        scheduleConfigLoad(applied ? 4000 : 600);
      }
    });
  };

  const sendToHost = (fields: Record<string, string | number>): void => {
    if (!bridge) return;
    const u = new URL(`http://127.0.0.1:${bridge.port}/e`);
    u.searchParams.set('token', bridge.token);
    u.searchParams.set('previewId', previewId);
    u.searchParams.set('seq', String(++seq));
    for (const [key, value] of Object.entries(fields)) {
      u.searchParams.set(key, String(value));
    }
    loadNonceScript(u.toString());
  };

  const postPending = (): void => {
    sendToHost({ kind: 'pending', count: fragments.length });
  };

  const docLabel = (): string => {
    try {
      const raw = document.getElementById('vscode-markdown-preview-data')?.getAttribute('data-settings');
      const settingsData = raw ? (JSON.parse(raw) as { source?: string }) : undefined;
      if (settingsData?.source) {
        const lastPart = settingsData.source.split(/[\\/]/).pop() ?? '';
        return decodeURIComponent(lastPart) || document.title || 'Markdown';
      }
    } catch {
      // Fall through to document.title.
    }
    return document.title || 'Markdown';
  };

  const isInContent = (node: Node | null): boolean => {
    const element = node instanceof Element ? node : (node?.parentElement ?? null);
    if (!element || !document.body) return false;
    const root = document.querySelector('.markdown-body');
    return root ? root.contains(element) : document.body.contains(element);
  };

  const translateNow = (force: boolean): void => {
    const text = pendingText().trim();
    if (!text || text.length > MAX_PREVIEW_TEXT_CHARS) return;
    clearTimer();
    if (!force && text === lastRequestedText) return;
    lastRequestedText = text;
    sendToHost({ kind: 'translate', text, label: docLabel() });
  };

  const schedule = (): void => {
    clearTimer();
    if (settings.autoDelayMs <= 0) return;
    timer = window.setTimeout(() => translateNow(false), settings.autoDelayMs);
  };

  document.addEventListener(
    'mousedown',
    (event) => {
      concatDownAtMouseDown = isConcatKey(event);
    },
    true
  );

  document.addEventListener(
    'mouseup',
    (event) => {
      if (!settings.enabled) return;
      const concatPressed = isConcatKey(event);
      const concatAtDown = concatDownAtMouseDown;
      // Let double-click / drag selection settle before reading it.
      window.setTimeout(() => {
        if (!settings.enabled) return;
        const selection = globalThis.getSelection();
        const text = selection?.toString().trim() ?? '';
        if (!text || !isInContent(selection?.anchorNode ?? null)) return;

        if ((concatPressed || concatAtDown) && fragments.length > 0) {
          if (fragments[fragments.length - 1] !== text) fragments.push(text);
        } else {
          fragments = [text];
        }
        postPending();
        if (pendingText().length <= MAX_AUTO_CHARS) {
          schedule();
        } else {
          clearTimer();
        }
      }, 0);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (event) => {
      if (!settings.enabled) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        event.altKey &&
        !event.shiftKey &&
        (event.key === 't' || event.key === 'T')
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (fragments.length === 0) {
          const selectionText = globalThis.getSelection()?.toString().trim();
          if (selectionText) fragments = [selectionText];
        }
        postPending();
        translateNow(true);
      }
    },
    true
  );

  // Refresh bridge state promptly when returning to the preview.
  window.addEventListener('focus', () => loadConfig());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loadConfig();
  });

  loadConfig();
}

boot();

export {};
