// Inbound side: routes host → webview messages to the viewer and the
// selection-translate controller.

import type { OutboundMessage } from '../messages/protocol';
import type { SelectionTranslateController } from './selectionTranslate';

export function installInboundRouter(app: PdfApplication, controller: SelectionTranslateController): void {
  globalThis.addEventListener('message', (event: MessageEvent) => {
    const message = event.data as OutboundMessage | undefined;
    if (!message) return;
    if (message.type === 'clearPending') controller.clearPending();
    else if (message.type === 'translateSettings') controller.updateSettings(message.settings);
    else if (message.type === 'goToDestination') {
      app.pdfLinkService?.goToDestination?.(message.dest);
    } else if (message.type === 'goToPage' && typeof message.page === 'number') {
      if (app.pdfViewer) app.pdfViewer.currentPageNumber = message.page;
    }
  });
}
