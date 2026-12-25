import type { InboundMessage } from './types';
import type { HandlerContext } from './context';

type PendingMsg = Extract<InboundMessage, { type: 'translatePending' }>;

/**
 * Mirrors the webview's concatenation state onto the sidebar: fragmentCount 0
 * means the pending text was cleared (or a fresh translation started).
 */
export function handleTranslatePending(msg: PendingMsg, ctx: HandlerContext): void {
  const fragmentCount = msg.fragmentCount ?? 0;
  ctx.bus.emit({
    kind: fragmentCount > 0 ? 'pending' : 'pendingCleared',
    requestId: `pending:${ctx.stateKey}`,
    timestamp: Date.now(),
    fragmentCount,
  });
}
