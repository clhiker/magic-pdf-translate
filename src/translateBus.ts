import * as vscode from 'vscode';

export type TranslateEventKind = 'start' | 'chunk' | 'end' | 'error' | 'pending' | 'pendingCleared';

/**
 * One event in a translation's lifecycle. `requestId` is globally unique
 * (preview-scoped sequence prefixed by the host) so the sidebar can group
 * streamed chunks into the right history entry even with multiple PDFs open.
 */
export interface TranslateEvent {
  kind: TranslateEventKind;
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

/**
 * Fan-out channel between the PDF previews (producers) and the translate
 * sidebar panel (single consumer). Kept free of webview types so both sides
 * can be unit-tested independently.
 */
export class TranslateBus implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<TranslateEvent>();
  public readonly onEvent = this.emitter.event;

  public emit(event: TranslateEvent): void {
    this.emitter.fire(event);
  }

  public dispose(): void {
    this.emitter.dispose();
  }
}
