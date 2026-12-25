import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as vscode from 'vscode';
import {
  PREVIEW_CONFIG_FILENAME,
  buildPreviewConfigScript,
  parsePreviewRequest,
  type MarkdownPreviewConfig,
  type PreviewBridgeEvent,
} from './markdownPreviewBridge';
import type { TranslateBus } from './translateBus';
import { TranslationService, getTranslateConfig } from './translationService';

/**
 * Connects VS Code's built-in Markdown preview (which runs in a webview owned by
 * `vscode.markdown-language-features`, so custom `postMessage` events would be
 * dropped there) to our shared TranslateBus.
 *
 * Transport:
 *  - host → preview: a tiny `dist/markdown-preview-config.js` resource written on
 *    startup / settings change, loaded by preview scripts with the preview's own
 *    CSP nonce (`script-src` permits nonce-matching script elements).
 *  - preview → host: GET requests to an ephemeral `127.0.0.1` HTTP server using
 *    `<script nonce>` loads, which are likewise allowed by the built-in preview's
 *    Strict CSP and are exempt from mixed-content blocking as loopback URLs.
 */
export class MarkdownPreviewTranslator implements vscode.Disposable {
  private readonly translator: TranslationService;
  private readonly token = crypto.randomBytes(18).toString('hex');
  private readonly configUri: vscode.Uri;
  private server?: http.Server;
  private port = 0;
  private clearSeq = 0;
  private disposed = false;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly lastSeqByPreview = new Map<string, number>();
  private readonly disposables: vscode.Disposable[] = [];

  public constructor(
    extensionUri: vscode.Uri,
    private readonly bus: TranslateBus,
    private readonly logger: vscode.LogOutputChannel,
    secrets: vscode.SecretStorage
  ) {
    this.translator = new TranslationService(logger, secrets);
    this.configUri = vscode.Uri.joinPath(extensionUri, 'dist', PREVIEW_CONFIG_FILENAME);

    const server = http.createServer({ maxHeaderSize: 128 * 1024 }, (req, res) => this.onRequest(req, res));
    this.server = server;
    server.on('error', (err: Error) => {
      this.logger.error(`Markdown preview bridge server error: ${err.message}`);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        this.port = addr.port;
        this.logger.info(`Markdown preview bridge listening on 127.0.0.1:${this.port}`);
        this.scheduleConfigWrite();
      }
    });

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('magicPdfTranslate')) this.scheduleConfigWrite();
      })
    );
  }

  /** Abort the in-flight translation (sidebar "停止"). */
  public cancel(): void {
    this.translator.cancel();
  }

  /** Clear pending concatenation fragments in every Markdown preview (sidebar clearPending). */
  public clearPending(): void {
    this.clearSeq += 1;
    this.scheduleConfigWrite();
    this.bus.emit({
      kind: 'pendingCleared',
      requestId: 'pending:markdownPreview',
      timestamp: Date.now(),
    });
  }

  private scheduleConfigWrite(): void {
    this.writeChain = this.writeChain
      .then(() => this.writeConfigFile())
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to write Markdown preview bridge config: ${message}`);
      });
  }

  private async writeConfigFile(): Promise<void> {
    if (!this.port || this.disposed) return;
    const cfg = getTranslateConfig();
    const payload: MarkdownPreviewConfig = {
      port: this.port,
      token: this.token,
      clearSeq: this.clearSeq,
      settings: {
        enabled: cfg.enabled,
        autoDelayMs: cfg.autoDelayMs,
        concatKey: cfg.concatKey,
      },
    };
    const bytes = new TextEncoder().encode(buildPreviewConfigScript(payload));
    await vscode.workspace.fs.writeFile(this.configUri, bytes);
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    // Loopback + token protects the endpoint; additionally refuse browser page
    // origins (Referer is omitted or vscode-webview://... inside VS Code previews).
    const referer = req.headers.referer;
    if (req.method !== 'GET' || (referer && !referer.includes('vscode-webview'))) {
      res.statusCode = 403;
      res.end('/* forbidden */');
      return;
    }

    const result = parsePreviewRequest(req.url ?? '', this.token);
    if (!result.ok) {
      res.statusCode = result.status;
      res.end('/* rejected */');
      return;
    }

    res.statusCode = 200;
    res.end('/* ok */');
    try {
      this.handleEvent(result.event);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Markdown preview bridge event failed: ${message}`);
    }
  }

  private handleEvent(event: PreviewBridgeEvent): void {
    // Requests can arrive out of order across parallel HTTP connections.
    const lastSeq = this.lastSeqByPreview.get(event.previewId) ?? -1;
    if (event.seq <= lastSeq) return;
    if (this.lastSeqByPreview.size >= 200 && !this.lastSeqByPreview.has(event.previewId)) {
      const oldest = this.lastSeqByPreview.keys().next().value;
      if (oldest) this.lastSeqByPreview.delete(oldest);
    }
    this.lastSeqByPreview.set(event.previewId, event.seq);

    switch (event.kind) {
      case 'pending':
        this.bus.emit({
          kind: 'pending',
          requestId: `pending:markdown:${event.previewId}`,
          fragmentCount: event.fragmentCount,
          timestamp: Date.now(),
        });
        break;
      case 'pendingCleared':
        this.bus.emit({
          kind: 'pendingCleared',
          requestId: `pending:markdown:${event.previewId}`,
          timestamp: Date.now(),
        });
        break;
      case 'translate':
        void this.runTranslate(event.text, event.docLabel ?? 'Markdown');
        break;
    }
  }

  private async runTranslate(text: string, docLabel: string): Promise<void> {
    const cfg = getTranslateConfig();
    if (!cfg.enabled) return;
    const requestId = `markdownPreview#${Date.now()}#${Math.random().toString(36).slice(2, 8)}`;
    this.bus.emit({ kind: 'start', requestId, timestamp: Date.now(), docLabel, text, targetLang: cfg.targetLang });
    this.logger.info(`Markdown preview translate: ${docLabel} ${text.length} chars`);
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
    this.disposed = true;
    if (this.server) {
      this.server.close();
      this.server.closeAllConnections();
      this.server = undefined;
    }
    this.translator.dispose();
    while (this.disposables.length) this.disposables.pop()?.dispose();
    void vscode.workspace.fs.delete(this.configUri, { useTrash: false }).then(undefined, () => {});
  }
}
