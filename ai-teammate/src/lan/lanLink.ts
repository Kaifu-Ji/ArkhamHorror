import { randomInt } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';
import { isLanAddress, object } from './lanDiscovery.js';

export const HELLO = 1;
export const CHUNK = 2;
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_JSON = 32 * 1024 * 1024;
const CHUNK_SIZE = 1100;
const MAX_CHUNKS = Math.floor(MAX_FRAME / CHUNK_SIZE);

export function encodeFrame(kind: number, data: Buffer): Buffer {
  if (data.length >= MAX_FRAME) throw new Error('LAN frame too large');
  const frame = Buffer.allocUnsafe(data.length + 5);
  frame.writeUInt32LE(data.length + 1);
  frame[4] = kind;
  data.copy(frame, 5);
  return frame;
}

export class FrameReader {
  private readonly header = Buffer.alloc(4);
  private offset = 0;
  private frame: Buffer | null = null;

  push(data: Buffer, receive: (frame: Buffer) => void): void {
    for (let cursor = 0; cursor < data.length;) {
      const target = this.frame ?? this.header;
      const size = Math.min(target.length - this.offset, data.length - cursor);
      data.copy(target, this.offset, cursor, cursor + size);
      cursor += size;
      this.offset += size;
      if (this.offset !== target.length) continue;
      this.offset = 0;
      if (this.frame) {
        this.frame = null;
        receive(target);
      } else {
        const length = target.readUInt32LE();
        if (length > MAX_FRAME) throw new Error('Invalid LAN frame length');
        if (length === 0) receive(Buffer.alloc(0));
        else this.frame = Buffer.allocUnsafe(length);
      }
    }
  }
}

export function encodeChunks(message: unknown, id: number): Buffer[] {
  const compressed = gzipSync(JSON.stringify(message), { level: 1 });
  const count = Math.ceil(compressed.length / CHUNK_SIZE);
  if (count > MAX_CHUNKS) throw new Error('LAN message too large');
  return Array.from({ length: count }, (_, index) => {
    const start = index * CHUNK_SIZE;
    const data = compressed.subarray(start, start + CHUNK_SIZE);
    const chunk = Buffer.allocUnsafe(8 + data.length);
    chunk.writeUInt32LE(id);
    chunk.writeUInt16LE(index, 4);
    chunk.writeUInt16LE(count, 6);
    data.copy(chunk, 8);
    return chunk;
  });
}

export class ChunkReader {
  private readonly partial = new Map<number, {count: number; parts: Map<number, Buffer>}>();

  push(chunk: Buffer): unknown {
    if (chunk.length < 9 || chunk.length > CHUNK_SIZE + 8) throw new Error('Invalid LAN chunk length');
    const id = chunk.readUInt32LE();
    const index = chunk.readUInt16LE(4);
    const count = chunk.readUInt16LE(6);
    if (count === 0 || count > MAX_CHUNKS || index >= count ||
        (index !== count - 1 && chunk.length !== CHUNK_SIZE + 8)) {
      throw new Error('Invalid LAN chunk header');
    }
    let pending = this.partial.get(id);
    if (!pending) {
      if (this.partial.size >= 4) throw new Error('Too many incomplete LAN messages');
      pending = { count, parts: new Map() };
      this.partial.set(id, pending);
    }
    if (pending.count !== count || pending.parts.has(index)) throw new Error('Conflicting LAN chunk');
    pending.parts.set(index, chunk.subarray(8));
    if (pending.parts.size !== count) return undefined;
    this.partial.delete(id);
    const compressed = Buffer.concat([...pending.parts].sort(([a], [b]) => a - b).map(([, part]) => part));
    return JSON.parse(gunzipSync(compressed, { maxOutputLength: MAX_JSON }).toString('utf8'));
  }
}

export class LanLink {
  private readonly socket: Socket;
  private readonly frames = new FrameReader();
  private readonly chunks = new ChunkReader();
  private heartbeat: NodeJS.Timeout;
  private lastIn = Date.now();
  private lastOut = 0;
  private messageId = randomInt(0xffffffff);
  private hostId = '';
  private failure: Error | undefined;

  constructor(
    address: string,
    port: number,
    hello: { id: string; name: string; ver: string; kind: 'game' },
    private readonly handlers: {
      welcome: (hostId: string) => void;
      message: (message: unknown) => void;
      close: (error?: Error) => void;
    },
  ) {
    if (!isLanAddress(address) || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('无效的局域网地址或端口');
    }
    this.socket = createConnection({ host: address, port });
    this.socket.setNoDelay(true);
    this.socket.on('connect', () => this.write(encodeFrame(HELLO, Buffer.from(JSON.stringify(hello)))));
    this.socket.on('data', (data) => {
      try { this.frames.push(data, (frame) => this.receive(frame)); }
      catch (error) { this.socket.destroy(error instanceof Error ? error : new Error(String(error))); }
    });
    this.socket.on('error', (error) => { this.failure = error; });
    this.socket.on('close', () => {
      clearInterval(this.heartbeat);
      this.handlers.close(this.failure);
    });
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      if (now - this.lastIn > (this.hostId ? 20_000 : 6_000)) {
        this.socket.destroy(new Error('主持人连接超时'));
      } else if (!this.socket.connecting && now - this.lastOut >= 2000) {
        this.write(Buffer.alloc(4));
      }
    }, 500);
  }

  private write(frame: Buffer): void {
    this.lastOut = Date.now();
    this.socket.write(frame);
  }

  private receive(frame: Buffer): void {
    this.lastIn = Date.now();
    if (!frame.length) return;
    if (frame[0] === HELLO && !this.hostId) {
      const response: unknown = JSON.parse(frame.subarray(1).toString('utf8'));
      if (!object(response)) throw new Error('无效的主持人握手');
      if (response.ok !== true) throw new Error(typeof response.error === 'string' ? response.error : '主持人拒绝加入');
      if (typeof response.id !== 'string' || !response.id) throw new Error('握手缺少主持人 ID');
      this.hostId = response.id;
      this.handlers.welcome(this.hostId);
    } else if (frame[0] === CHUNK) {
      if (!this.hostId) throw new Error('LAN message before welcome');
      const message = this.chunks.push(frame.subarray(1));
      if (message !== undefined) this.handlers.message(message);
    }
  }

  send(message: unknown): void {
    if (!this.hostId || this.socket.destroyed || this.socket.writableEnded) throw new Error('尚未连接主持人');
    this.messageId = (this.messageId + 1) >>> 0;
    for (const chunk of encodeChunks(message, this.messageId)) this.write(encodeFrame(CHUNK, chunk));
  }

  close(graceful = false): void {
    if (graceful) {
      this.socket.end();
      this.socket.setTimeout(1_000, () => this.socket.destroy());
    } else {
      this.socket.destroy();
    }
  }
}
