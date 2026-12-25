// Zotero-style selection translation: watches text selections in the PDF text
// layer, accumulates fragments while the concat key is held, and posts
// translate / translatePending messages to the host. Results render in the
// sidebar panel — nothing floats over the document.

import type { BootstrapConfig, TranslateBootstrap } from '../messages/protocol';
import type { HostBridge } from './host';

export interface SelectionTranslateController {
  /** Translate the current pending text immediately (toolbar / shortcut). */
  triggerNow(): void;
  /** Drop accumulated fragments (sidebar "清空" or host clearPending). */
  clearPending(): void;
  /** Apply live settings updates coming from the host. */
  updateSettings(settings: TranslateBootstrap): void;
}

export function createSelectionTranslate(cfg: BootstrapConfig, vscodeApi: HostBridge): SelectionTranslateController {
  let settings = cfg.translate;
  let fragments: string[] = [];
  let lastRequestedText = '';
  let timer: number | undefined;
  let requestSeq = 0;
  // 记录按下鼠标时的拼接键状态：拖选途中松开 ⌘ 也能被识别为拼接。
  let concatDownAtMouseDown = false;

  const pendingText = (): string => fragments.join('\n\n');

  const clearTimer = (): void => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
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

  const isInTextLayer = (node: Node | null): boolean => {
    const element = node instanceof Element ? node : (node?.parentElement ?? null);
    return !!element?.closest('.textLayer');
  };

  const postPending = (): void => {
    vscodeApi.postMessage({
      type: 'translatePending',
      fragmentCount: fragments.length,
      preview: pendingText().slice(0, 200),
    });
  };

  const translateNow = (force: boolean): void => {
    const text = pendingText().trim();
    if (!text) return;
    clearTimer();
    if (!force && text === lastRequestedText) return;
    lastRequestedText = text;
    requestSeq += 1;
    vscodeApi.postMessage({
      type: 'translate',
      text,
      page: PDFViewerApplication.pdfViewer?.currentPageNumber,
      requestId: requestSeq,
    });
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
      const selection = globalThis.getSelection();
      const text = selection?.toString().trim() ?? '';
      if (!text) return;
      if (!isInTextLayer(selection?.anchorNode ?? null)) return;

      if ((isConcatKey(event) || concatDownAtMouseDown) && fragments.length > 0) {
        // 拼接键+划词（macOS 默认 ⌘）：把新选区拼接到当前待译文本。
        if (fragments[fragments.length - 1] !== text) fragments.push(text);
      } else {
        // 普通划词：开始一次新的翻译。
        fragments = [text];
      }
      postPending();
      schedule();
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
        translateNow(true);
      }
    },
    true
  );

  return {
    triggerNow(): void {
      if (fragments.length === 0) {
        const selectionText = globalThis.getSelection()?.toString().trim();
        if (selectionText) fragments = [selectionText];
      }
      translateNow(true);
    },
    clearPending(): void {
      clearTimer();
      fragments = [];
      lastRequestedText = '';
      postPending();
    },
    updateSettings(next: TranslateBootstrap): void {
      settings = next;
      if (!settings.enabled) clearTimer();
    },
  };
}
