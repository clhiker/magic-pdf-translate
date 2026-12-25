// Translate sidebar panel: renders streamed translation history, the pending
// concatenation state and a manual input box. All translation happens in the
// extension host; this script only renders and posts user intents.

import { TRANSLATE_MODELS } from '../messages/protocol';

interface TranslateEventLike {
  kind: 'start' | 'chunk' | 'end' | 'error' | 'pending' | 'pendingCleared';
  requestId: string;
  timestamp: number;
  docLabel?: string;
  page?: number;
  text?: string;
  chunk?: string;
  error?: string;
  errorCode?: string;
  targetLang?: string;
  fragmentCount?: number;
}

interface PanelEntry {
  requestId: string;
  docLabel?: string;
  page?: number;
  text: string;
  targetLang?: string;
  translation: string;
  status: 'streaming' | 'done' | 'error';
  error?: string;
  errorCode?: string;
  timestamp: number;
}

interface PanelSettings {
  targetLang: string;
  enabled: boolean;
  model: string;
}

type Pending = { fragmentCount: number } | null;

type HostMessage =
  | { type: 'init'; entry: PanelEntry | null; pending: Pending; settings: PanelSettings }
  | { type: 'event'; event: TranslateEventLike }
  | { type: 'settings'; settings: PanelSettings };

const vscodeApi = acquireVsCodeApi();

const LANG_OPTIONS: [string, string][] = [
  ['zh', '中文'],
  ['en', 'English'],
  ['ja', '日本語'],
  ['ko', '한국어'],
  ['de', 'Deutsch'],
  ['fr', 'Français'],
  ['es', 'Español'],
  ['ru', 'Русский'],
];

const listEl = document.getElementById('tpList')!;
const emptyEl = document.getElementById('tpEmpty')!;
const pendingEl = document.getElementById('tpPending')!;
const stopEl = document.getElementById('tpStop') as HTMLButtonElement;
const clearHistoryEl = document.getElementById('tpClearHistory')!;
const targetEl = document.getElementById('tpTarget') as HTMLSelectElement;
const modelEl = document.getElementById('tpModel') as HTMLSelectElement;
const manualEl = document.getElementById('tpManual') as HTMLTextAreaElement;
const manualRunEl = document.getElementById('tpManualRun')!;

interface CardRefs {
  translation: HTMLElement;
  status: HTMLElement;
  errorBox: HTMLElement;
  errorText: HTMLElement;
  setKey: HTMLButtonElement;
}

const cards = new Map<string, CardRefs>();
const streaming = new Set<string>();

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

function updateEmpty(): void {
  emptyEl.hidden = listEl.children.length > 0;
}

function updateStop(): void {
  stopEl.hidden = streaming.size === 0;
}

function buildCard(entry: PanelEntry): HTMLElement {
  const root = el('article', 'tp-entry');
  root.dataset.id = entry.requestId;

  const translation = el('div', 'tp-translation', entry.translation);

  const head = el('header', 'tp-entry-head');
  head.append(el('span', 'tp-doc', entry.docLabel ?? 'PDF'));
  if (entry.page) head.append(el('span', 'tp-page', `P${entry.page}`));
  head.append(el('span', 'tp-time', formatTime(entry.timestamp)));
  const status = el('span', 'tp-status');
  head.append(status);
  head.append(el('span', 'tp-spacer'));

  const copyBtn = el('button', 'tp-iconbtn', '复制');
  copyBtn.title = '复制译文';
  copyBtn.addEventListener('click', () => {
    const text = translation.textContent ?? '';
    if (text) void navigator.clipboard?.writeText(text);
  });
  head.append(copyBtn);

  const source = el('details', 'tp-source');
  source.append(el('summary', undefined, `原文（${entry.text.length} 字符）`), el('div', 'tp-source-text', entry.text));

  const errorBox = el('div', 'tp-error');
  errorBox.hidden = true;
  const errorText = el('span');
  const setKey = el('button', 'tp-primary', '设置 API Key');
  setKey.hidden = true;
  setKey.addEventListener('click', () => vscodeApi.postMessage({ type: 'setApiKey' }));
  errorBox.append(errorText, setKey);

  root.append(head, source, translation, errorBox);

  if (entry.status === 'streaming') {
    status.textContent = '翻译中…';
    streaming.add(entry.requestId);
  }
  if (entry.status === 'error') {
    errorBox.hidden = false;
    errorText.textContent = entry.error ?? '翻译失败';
    setKey.hidden = entry.errorCode !== 'missingKey';
  }

  cards.set(entry.requestId, { translation, status, errorBox, errorText, setKey });
  return root;
}

function renderEntry(entry: PanelEntry | null): void {
  cards.clear();
  streaming.clear();
  listEl.textContent = '';
  if (entry) listEl.append(buildCard(entry));
  updateEmpty();
  updateStop();
}

function renderPending(pending: Pending): void {
  if (pending && pending.fragmentCount > 0) {
    pendingEl.textContent = `拼接 ${pending.fragmentCount} 段`;
    const clear = el('button', 'tp-pending-clear', '✕');
    clear.title = '清空拼接';
    clear.addEventListener('click', () => vscodeApi.postMessage({ type: 'clearPending' }));
    pendingEl.append(' ', clear);
    pendingEl.hidden = false;
  } else {
    pendingEl.textContent = '';
    pendingEl.hidden = true;
  }
}

function applySettings(settings: PanelSettings): void {
  if (targetEl.options.length === 0) {
    for (const [code, name] of LANG_OPTIONS) {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = name;
      targetEl.append(option);
    }
  }
  if (modelEl.options.length === 0) {
    for (const model of TRANSLATE_MODELS) {
      const option = document.createElement('option');
      option.value = model.value;
      option.textContent = model.value;
      option.title = model.hint;
      modelEl.append(option);
    }
  }
  // A model typed manually in settings.json may not be in the list yet.
  if (settings.model && ![...modelEl.options].some((o) => o.value === settings.model)) {
    const option = document.createElement('option');
    option.value = settings.model;
    option.textContent = settings.model;
    option.title = '自定义模型（来自设置）';
    modelEl.append(option);
  }
  targetEl.value = settings.targetLang;
  modelEl.value = settings.model;
}

function onTranslateEvent(event: TranslateEventLike): void {
  switch (event.kind) {
    case 'start': {
      // 新翻译直接覆盖上一段（刷新式显示，不堆叠历史）。
      renderEntry({
        requestId: event.requestId,
        docLabel: event.docLabel,
        page: event.page,
        text: event.text ?? '',
        targetLang: event.targetLang,
        translation: '',
        status: 'streaming',
        timestamp: event.timestamp,
      });
      break;
    }
    case 'chunk': {
      const card = cards.get(event.requestId);
      if (card && event.chunk) card.translation.textContent = (card.translation.textContent ?? '') + event.chunk;
      break;
    }
    case 'end': {
      const card = cards.get(event.requestId);
      if (card) card.status.textContent = '';
      streaming.delete(event.requestId);
      updateStop();
      break;
    }
    case 'error': {
      const card = cards.get(event.requestId);
      if (card) {
        card.status.textContent = '';
        card.errorBox.hidden = false;
        card.errorText.textContent = event.error ?? '翻译失败';
        card.setKey.hidden = event.errorCode !== 'missingKey';
      }
      streaming.delete(event.requestId);
      updateStop();
      break;
    }
    case 'pending':
      renderPending({ fragmentCount: event.fragmentCount ?? 0 });
      break;
    case 'pendingCleared':
      renderPending(null);
      break;
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  const message = event.data as HostMessage;
  if (!message) return;
  if (message.type === 'init') {
    renderEntry(message.entry);
    renderPending(message.pending);
    applySettings(message.settings);
  } else if (message.type === 'settings') {
    applySettings(message.settings);
  } else if (message.type === 'event') {
    onTranslateEvent(message.event);
  }
});

stopEl.addEventListener('click', () => vscodeApi.postMessage({ type: 'stop' }));
clearHistoryEl.addEventListener('click', () => vscodeApi.postMessage({ type: 'clearHistory' }));
targetEl.addEventListener('change', () => vscodeApi.postMessage({ type: 'setTarget', lang: targetEl.value }));
modelEl.addEventListener('change', () => vscodeApi.postMessage({ type: 'setModel', model: modelEl.value }));

const submitManual = (): void => {
  const text = manualEl.value;
  if (!text.trim()) return;
  vscodeApi.postMessage({ type: 'manualTranslate', text });
  manualEl.value = '';
};
manualRunEl.addEventListener('click', submitManual);
manualEl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    submitManual();
  }
});

vscodeApi.postMessage({ type: 'ready' });
