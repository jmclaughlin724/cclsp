import { logger } from '../logger.js';
import type { LSPMessage } from './types.js';

export type MessageHandler = (message: LSPMessage) => void;

function parseContentLength(header: string): number | null {
  for (const line of header.split('\r\n')) {
    if (line.startsWith('Content-Length:')) {
      const value = Number.parseInt(line.slice('Content-Length:'.length).trim(), 10);
      return Number.isFinite(value) ? value : null;
    }
  }
  return null;
}

/**
 * The process surface JsonRpcTransport consumes. A real ChildProcess
 * satisfies this structurally; tests may supply a minimal fake.
 */
export interface TransportProcess {
  stdout: {
    on(event: string, listener: (chunk: unknown) => void): unknown;
  };
  stdin: {
    write(chunk: string | Buffer): boolean;
  };
}

export class JsonRpcTransport {
  private nextId = 1;
  private pendingRequests: Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
  > = new Map();
  private buffer: Buffer = Buffer.alloc(0);

  constructor(
    private readonly process: TransportProcess,
    private readonly onMessage: MessageHandler
  ) {
    this.setupStdoutHandler();
  }

  private setupStdoutHandler(): void {
    this.process.stdout?.on('data', (data: unknown) => {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
      this.buffer = Buffer.concat([this.buffer, chunk]);

      while (true) {
        const headerEndIndex = this.buffer.indexOf('\r\n\r\n');
        if (headerEndIndex === -1) {
          break;
        }

        const headerPart = this.buffer.toString('utf8', 0, headerEndIndex);
        const contentLength = parseContentLength(headerPart);
        if (contentLength === null) {
          this.buffer = this.buffer.subarray(headerEndIndex + 4);
          continue;
        }

        const messageStart = headerEndIndex + 4;
        if (this.buffer.length < messageStart + contentLength) {
          break;
        }

        const messageContent = this.buffer.toString(
          'utf8',
          messageStart,
          messageStart + contentLength
        );
        this.buffer = this.buffer.subarray(messageStart + contentLength);

        try {
          const message: LSPMessage = JSON.parse(messageContent);
          this.handleIncoming(message);
        } catch (error) {
          logger.error(`Failed to parse LSP message: ${error}\n`);
        }
      }
    });
  }

  private handleIncoming(message: LSPMessage): void {
    // A response carries an id and no method; a server-initiated request
    // carries both. Without this distinction, a server request whose id
    // collides with a pending client request resolves it with garbage.
    if (
      message.method === undefined &&
      message.id !== undefined &&
      this.pendingRequests.has(message.id)
    ) {
      const request = this.pendingRequests.get(message.id);
      if (!request) return;
      const { resolve, reject } = request;
      this.pendingRequests.delete(message.id);

      if (message.error) {
        reject(new Error(message.error.message || 'LSP Error'));
      } else {
        resolve(message.result);
      }
      return;
    }

    if (message.method) {
      this.onMessage(message);
    }
  }

  sendMessage(message: LSPMessage): void {
    const content = JSON.stringify(message);
    const header = `Content-Length: ${Buffer.byteLength(content)}\r\n\r\n`;
    this.process.stdin?.write(header + content);
  }

  sendRequest(method: string, params: unknown, timeout = 30000): Promise<unknown> {
    const id = this.nextId++;
    const message: LSPMessage = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`LSP request timeout: ${method} (${timeout}ms)`));
      }, timeout);

      this.pendingRequests.set(id, {
        resolve: (value: unknown) => {
          clearTimeout(timeoutId);
          resolve(value);
        },
        reject: (reason?: unknown) => {
          clearTimeout(timeoutId);
          reject(reason);
        },
      });

      this.sendMessage(message);
    });
  }

  rejectAllPending(reason: string): void {
    const pending = [...this.pendingRequests.values()];
    this.pendingRequests.clear();
    for (const { reject } of pending) {
      reject(new Error(reason));
    }
  }

  sendNotification(method: string, params: unknown): void {
    const message: LSPMessage = {
      jsonrpc: '2.0',
      method,
      params,
    };
    this.sendMessage(message);
  }
}
