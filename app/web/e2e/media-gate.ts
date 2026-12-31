import { connect, createServer, type Server, type Socket } from 'node:net';

import { E2E } from './settings';

interface Call {
  browser: Socket;
  server: Socket | null;
  /** What the browser said so far, for a call that waits at the gate. */
  first: Buffer;
}

/**
 * Stands between the app and the LiveKit server. Everything passes, the
 * server API too, until a test holds or cuts the signal connection: the
 * WebSocket that a browser joins with. Audio and video do not come through
 * here, they go straight to the server.
 */
export class MediaGate {
  private readonly listener: Server;
  private readonly calls = new Set<Call>();
  private mode: 'open' | 'hold' | 'cut' = 'open';

  private constructor() {
    const target = new URL(E2E.liveKitUrl!);
    this.listener = createServer((browser) => {
      browser.on('error', () => undefined);
      browser.once('data', (first: Buffer) => {
        const signal = /^GET \/rtc[^ ]* /.test(first.toString('latin1'));
        const call: Call = { browser, server: null, first };
        const pass = () => {
          const server = connect(Number(target.port), target.hostname);
          server.on('error', () => browser.destroy());
          server.on('close', () => browser.destroy());
          browser.on('close', () => server.destroy());
          call.server = server;
          server.write(call.first);
          browser.pipe(server).pipe(browser);
        };
        if (!signal) return pass();
        if (this.mode === 'cut') return browser.destroy();
        this.calls.add(call);
        browser.on('close', () => this.calls.delete(call));
        if (this.mode === 'open') return pass();
        browser.pause();
        this.waiting.push(pass);
      });
    });
  }

  private waiting: (() => void)[] = [];

  static async listen(port: number): Promise<MediaGate> {
    const gate = new MediaGate();
    await new Promise<void>((resolve, reject) => {
      gate.listener.once('error', reject);
      gate.listener.listen(port, '127.0.0.1', resolve);
    });
    return gate;
  }

  /** New joins get no answer until `release`. */
  hold(): void {
    this.mode = 'hold';
  }

  get held(): number {
    return this.waiting.length;
  }

  /** The browser no longer hears the server, which still hears the browser. */
  mute(): void {
    for (const { browser, server } of this.calls) {
      server?.unpipe(browser);
      server?.pause();
    }
  }

  /** The connection is gone, and none comes about until `release`. */
  cut(): void {
    this.mode = 'cut';
    for (const { browser } of this.calls) browser.destroy();
  }

  release(): void {
    this.mode = 'open';
    for (const pass of this.waiting.splice(0)) pass();
    for (const { browser, server } of this.calls) {
      if (server?.isPaused()) server.pipe(browser);
    }
  }

  async close(): Promise<void> {
    this.release();
    for (const { browser } of this.calls) browser.destroy();
    await new Promise((resolve) => this.listener.close(resolve));
  }
}
