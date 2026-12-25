import * as path from 'node:path';
import type { InboundMessage } from './types';
import type { HandlerContext } from './context';
import { getTranslateConfig } from '../translationService';

type TranslateMsg = Extract<InboundMessage, { type: 'translate' }>;

/**
 * Runs a translation for the requesting preview and publishes its lifecycle
 * onto the shared bus; the sidebar panel renders the result.
 */
export function handleTranslate(msg: TranslateMsg, ctx: HandlerContext): void {
  if (typeof msg.text !== 'string' || msg.text.length === 0) return;
  const cfg = getTranslateConfig();
  if (!cfg.enabled) return;

  const requestId = `${ctx.stateKey}#${Date.now()}#${msg.requestId ?? 0}`;
  ctx.bus.emit({
    kind: 'start',
    requestId,
    timestamp: Date.now(),
    docLabel: path.basename(ctx.resource.fsPath),
    page: msg.page,
    text: msg.text,
    targetLang: cfg.targetLang,
  });

  void ctx.translator.translate(msg.text, cfg, (out) => {
    if (out.type === 'translateChunk') {
      ctx.bus.emit({ kind: 'chunk', requestId, chunk: out.chunk, timestamp: Date.now() });
    } else if (out.error && out.errorCode !== 'cancelled') {
      ctx.bus.emit({ kind: 'error', requestId, error: out.error, errorCode: out.errorCode, timestamp: Date.now() });
    } else {
      // Completed or superseded by a newer request: close the entry quietly.
      ctx.bus.emit({ kind: 'end', requestId, timestamp: Date.now() });
    }
  });
}
