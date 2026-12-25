import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { TranslateBus, type TranslateEvent } from './translateBus';
import { TranslationService, getTranslateConfig } from './translationService';

export const TRANSLATE_VIEW_ID = 'magicPdfTranslate.translateView';

export interface TranslatePanelActions {
  /** Cancel every in-flight translation (previews + panel-local). */
  onStop(): void;
  /** Ask all PDF previews to drop their pending concatenation. */
  onClearPending(): void;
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

/**
 * Sidebar view that renders the latest translation streamed by any PDF preview
 * via the shared TranslateBus, plus a manual input for ad-hoc text. Each new
 * translation replaces the previous card (refresh-in-place, no history pile).
 */
export class TranslatePanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private viewDisposables: vscode.Disposable[] = [];
  private current: PanelEntry | null = null;
  private pending: { fragmentCount: number } | null = null;
  private hasRevealed = false;
  private readonly translator: TranslationService;
  private readonly busSub: vscode.Disposable;

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly bus: TranslateBus,
    private readonly logger: vscode.LogOutputChannel,
    secrets: vscode.SecretStorage,
    private readonly actions: TranslatePanelActions
  ) {
    this.translator = new TranslationService(logger, secrets);
    this.busSub = bus.onEvent((event) => this.onBusEvent(event));
  }

  public resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.viewDisposables.forEach((d) => void d.dispose());
    this.viewDisposables = [];

    view.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    view.webview.html = this.renderHtml(view.webview);
    this.viewDisposables.push(view.webview.onDidReceiveMessage((m: unknown) => void this.onPanelMessage(m)));
    view.onDidDispose(() => {
      this.viewDisposables.forEach((d) => void d.dispose());
      this.viewDisposables = [];
      if (this.view === view) this.view = undefined;
    });
  }

  /** Re-post settings after a configuration change (called by extension.ts). */
  public refreshSettings(): void {
    this.post({ type: 'settings', settings: this.currentSettings() });
  }

  public dispose(): void {
    this.translator.dispose();
    this.busSub.dispose();
    this.viewDisposables.forEach((d) => void d.dispose());
    this.viewDisposables = [];
  }

  private currentSettings(): { targetLang: string; enabled: boolean; model: string } {
    const cfg = getTranslateConfig();
    return { targetLang: cfg.targetLang, enabled: cfg.enabled, model: cfg.model };
  }

  private post(message: unknown): void {
    void this.view?.webview.postMessage(message);
  }

  private onBusEvent(event: TranslateEvent): void {
    switch (event.kind) {
      case 'start': {
        this.current = {
          requestId: event.requestId,
          docLabel: event.docLabel,
          page: event.page,
          text: event.text ?? '',
          targetLang: event.targetLang,
          translation: '',
          status: 'streaming',
          timestamp: event.timestamp,
        };
        this.revealOnStart();
        break;
      }
      case 'chunk': {
        if (this.current?.requestId === event.requestId) this.current.translation += event.chunk ?? '';
        break;
      }
      case 'end': {
        if (this.current?.requestId === event.requestId) this.current.status = 'done';
        break;
      }
      case 'error': {
        if (this.current?.requestId === event.requestId) {
          this.current.status = 'error';
          this.current.error = event.error;
          this.current.errorCode = event.errorCode;
        }
        break;
      }
      case 'pending': {
        this.pending = { fragmentCount: event.fragmentCount ?? 0 };
        break;
      }
      case 'pendingCleared': {
        this.pending = null;
        break;
      }
    }
    this.post({ type: 'event', event });
  }

  /**
   * Bring the panel into view on the first translation (or every one, per the
   * magicPdfTranslate.autoReveal setting). Never steals focus from the PDF:
   * the sidebar is only focused when it was hidden.
   */
  private revealOnStart(): void {
    const cfg = getTranslateConfig();
    if (cfg.autoReveal === 'never') return;
    if (this.view?.visible) {
      this.hasRevealed = true;
      return;
    }
    if (cfg.autoReveal === 'first' && this.hasRevealed) return;
    this.hasRevealed = true;
    void vscode.commands.executeCommand(`${TRANSLATE_VIEW_ID}.focus`);
  }

  private async onPanelMessage(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as { type?: string; lang?: string; text?: string; model?: string };
    switch (msg.type) {
      case 'ready':
        this.post({
          type: 'init',
          entry: this.current,
          pending: this.pending,
          settings: this.currentSettings(),
        });
        break;
      case 'setTarget':
        if (typeof msg.lang === 'string' && msg.lang) {
          await vscode.workspace
            .getConfiguration('magicPdfTranslate')
            .update('targetLang', msg.lang, vscode.ConfigurationTarget.Global);
        }
        break;
      case 'setModel':
        if (typeof msg.model === 'string' && msg.model) {
          await vscode.workspace
            .getConfiguration('magicPdfTranslate')
            .update('model', msg.model, vscode.ConfigurationTarget.Global);
        }
        break;
      case 'setApiKey':
        await vscode.commands.executeCommand('magicPdfTranslate.setApiKey');
        break;
      case 'stop':
        this.translator.cancel();
        this.actions.onStop();
        break;
      case 'clearPending':
        this.actions.onClearPending();
        break;
      case 'clearHistory':
        this.current = null;
        this.post({
          type: 'init',
          entry: this.current,
          pending: this.pending,
          settings: this.currentSettings(),
        });
        break;
      case 'manualTranslate':
        if (typeof msg.text === 'string') void this.runManual(msg.text);
        break;
    }
  }

  private async runManual(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const cfg = getTranslateConfig();
    const requestId = `manual#${Date.now()}`;
    this.bus.emit({
      kind: 'start',
      requestId,
      text: trimmed,
      docLabel: '手动输入',
      timestamp: Date.now(),
      targetLang: cfg.targetLang,
    });
    await this.translator.translate(trimmed, cfg, (out) => {
      if (out.type === 'translateChunk') {
        this.bus.emit({ kind: 'chunk', requestId, chunk: out.chunk, timestamp: Date.now() });
      } else if (out.error) {
        this.bus.emit({ kind: 'error', requestId, error: out.error, errorCode: out.errorCode, timestamp: Date.now() });
      } else {
        this.bus.emit({ kind: 'end', requestId, timestamp: Date.now() });
      }
    });
  }

  private renderHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const concatLabels: Record<string, string> = { ctrl: 'Ctrl', cmd: '⌘ Command', alt: 'Alt', none: '' };
    const concatLabel = concatLabels[getTranslateConfig().concatKey] ?? '⌘ Command';
    const concatHint = concatLabel
      ? `按住 <kbd>${concatLabel}</kbd> 划词可拼接多段一起翻译。`
      : '拼接已关闭（可在设置中修改 magicPdfTranslate.concatKey）。';
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'translatePanel.js')).toString();
    const cssUri = webview
      .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'translate-panel.css'))
      .toString();
    const csp = [
      `default-src 'none'`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `font-src ${webview.cspSource}`,
      `img-src ${webview.cspSource} data:`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${cssUri}">
<title>划词翻译</title>
</head>
<body>
<header class="tp-header">
  <div class="tp-title-row">
    <span class="tp-title">划词翻译</span>
    <button id="tpStop" class="tp-linkbtn" hidden>停止</button>
    <button id="tpClearHistory" class="tp-linkbtn" title="清空当前显示">清空</button>
  </div>
  <div class="tp-status-row">
    <span id="tpPending" class="tp-pending" hidden></span>
    <span class="tp-spacer"></span>
    <select id="tpModel" class="tp-select tp-model" title="翻译模型"></select>
    <select id="tpTarget" class="tp-select tp-target" title="目标语言"></select>
  </div>
</header>
<main id="tpList" class="tp-list"></main>
<div id="tpEmpty" class="tp-empty">
  <span>在 PDF 或 Markdown 预览中划选文字，译文会显示在这里。</span>
  <span>${concatHint}</span>
</div>
<footer class="tp-footer">
  <textarea id="tpManual" rows="1" placeholder="手动输入文本（Ctrl/Cmd+Enter 翻译）"></textarea>
  <button id="tpManualRun" class="tp-primary">翻译</button>
</footer>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
