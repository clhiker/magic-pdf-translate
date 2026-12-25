import * as path from 'node:path';
import * as vscode from 'vscode';
import type { TranslateBus } from './translateBus';
import { TranslationService, getTranslateConfig, type TranslateConfig } from './translationService';

/**
 * Auto-translate selections larger than this are ignored: Cmd+A or a stray
 * select-all should not burn tokens / replace the panel content.
 */
const MAX_AUTO_CHARS = 1200;

/**
 * Editor-selection translation for plain-text languages (Markdown by default).
 * Unlike the PDF path there is no webview in between: editor selections are
 * real text ranges, so we debounce the selection, run the same
 * TranslationService, and publish results on the shared bus (rendered by the
 * sidebar panel).
 */
export class EditorSelectionTranslator implements vscode.Disposable {
  private readonly translator: TranslationService;
  private readonly disposables: vscode.Disposable[] = [];
  private pending?: { docUri: string; text: string; timer: NodeJS.Timeout };

  public constructor(
    private readonly bus: TranslateBus,
    private readonly logger: vscode.LogOutputChannel,
    secrets: vscode.SecretStorage
  ) {
    this.translator = new TranslationService(logger, secrets);
    this.disposables.push(
      vscode.window.onDidChangeTextEditorSelection((event) => this.onSelection(event)),
      vscode.window.onDidChangeActiveTextEditor(() => this.cancelPending())
    );
  }

  private onSelection(event: vscode.TextEditorSelectionChangeEvent): void {
    const cfg = getTranslateConfig();
    if (!cfg.enabled) return;
    const editor = event.textEditor;
    if (!cfg.editorLanguages.includes(editor.document.languageId)) return;

    const selection = event.selections[0];
    if (!selection || selection.isEmpty) return; // cursor moves don't trigger
    const text = editor.document.getText(selection).trim();
    if (!text) return;
    if (text.length > MAX_AUTO_CHARS) {
      this.cancelPending();
      return;
    }

    const docUri = editor.document.uri.toString();
    if (this.pending && this.pending.docUri === docUri && this.pending.text === text) return;

    this.cancelPending();
    const timer = setTimeout(() => {
      this.pending = undefined;
      void this.run(text, editor.document, cfg);
    }, cfg.autoDelayMs);
    this.pending = { docUri, text, timer };
  }

  private cancelPending(): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    this.pending = undefined;
  }

  /** Explicit trigger (command palette / keybinding); no size limit applied. */
  public translateSelection(): void {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) return;
    const text = editor.document.getText(editor.selection).trim();
    if (!text) return;
    const cfg = getTranslateConfig();
    if (!cfg.enabled) return;
    this.cancelPending();
    void this.run(text, editor.document, cfg);
  }

  private async run(text: string, document: vscode.TextDocument, cfg: TranslateConfig): Promise<void> {
    const requestId = `editor#${document.uri.toString()}#${Date.now()}`;
    const docLabel = path.basename(document.fileName || document.uri.fsPath);
    this.bus.emit({ kind: 'start', requestId, timestamp: Date.now(), docLabel, text, targetLang: cfg.targetLang });
    this.logger.info(`Editor translate: ${docLabel} ${text.length} chars`);
    await this.translator.translate(text, cfg, (out) => {
      if (out.type === 'translateChunk') {
        this.bus.emit({ kind: 'chunk', requestId, chunk: out.chunk, timestamp: Date.now() });
      } else if (out.error && out.errorCode !== 'cancelled') {
        this.bus.emit({ kind: 'error', requestId, error: out.error, errorCode: out.errorCode, timestamp: Date.now() });
      } else {
        this.bus.emit({ kind: 'end', requestId, timestamp: Date.now() });
      }
    });
  }

  public dispose(): void {
    this.cancelPending();
    this.translator.dispose();
    while (this.disposables.length) this.disposables.pop()?.dispose();
  }
}
