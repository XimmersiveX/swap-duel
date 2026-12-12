import type { ClientMsg, ServerMsg } from '../net/protocol';
import { serverUrl } from './server';

/** A two-player game's line to its lobby: the game server (Net), or one in the page (LocalLink). */
export interface Link {
  readonly connected: boolean;
  /** Whether the room can be rejoined later (and shared): worth keeping its token and its link. */
  readonly rejoinable: boolean;
  /** Sends if connected; returns whether it went out. */
  send(m: ClientMsg): boolean;
  /** Try again now (e.g. the page came back to the foreground). */
  wake(): void;
  close(): void;
}

/**
 * One WebSocket to the game server that comes back by itself after a drop (screen off, network
 * change). On every (re)connect it calls onOpen, where the caller re-joins its room with its token.
 */
export class Net implements Link {
  readonly rejoinable = true;
  private ws: WebSocket | null = null;
  private retry = 0;
  private closed = false;
  private timer = 0;

  constructor(
    private onMessage: (m: ServerMsg) => void,
    private onOpen: () => void,
    private onStatus: (connected: boolean) => void,
  ) {
    this.connect();
  }

  private connect() {
    const ws = new WebSocket(serverUrl());
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.onStatus(true);
      this.onOpen();
    };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data)) as ServerMsg;
        // Answered here at once, so the server times the network, not the game.
        if (m.t === 'ping') return void this.send({ t: 'pong', n: m.n });
        this.onMessage(m);
      } catch {
        // A garbled message is ignored; the hash check catches any drift it causes.
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.onStatus(false);
      if (this.closed) return;
      // Back off a little each time, up to 5 s.
      this.timer = window.setTimeout(() => this.connect(), Math.min(5000, 500 * 2 ** this.retry++));
    };
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /** Sends if connected; returns whether it went out. */
  send(m: ClientMsg): boolean {
    if (!this.connected) return false;
    this.ws!.send(JSON.stringify(m));
    return true;
  }

  /** Try again now (e.g. the page came back to the foreground). */
  wake() {
    if (this.closed || this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) return;
    clearTimeout(this.timer);
    this.connect();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
  }
}
