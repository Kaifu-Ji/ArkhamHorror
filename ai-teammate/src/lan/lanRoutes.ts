import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PRESET_DECKS } from '../data/presetDecks.js';
import { discoverLanRooms, GAME_PORT, isLanAddress, object, type LanRoomInfo } from './lanDiscovery.js';
import type { LanSession } from './lanSession.js';
import { LAN_HTML, LAN_SCRIPT } from './lanUi.js';

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new HttpError(415, '请使用 JSON 请求');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((size += bytes.length) > 8192) {
      req.resume();
      throw new HttpError(413, '请求太大');
    }
    chunks.push(bytes);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, '无效的 JSON'); }
  if (!object(parsed)) throw new HttpError(400, '无效的 JSON 对象');
  return parsed;
}

function text(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || Array.from(value.trim()).length > limit) {
    throw new HttpError(400, `${label}不能为空，最多 ${limit} 字`);
  }
  return value.trim();
}

export function createLanRoutes(
  session: LanSession,
  options: { port: number; addresses: string[]; pairingCode?: string; modelConfigured: boolean },
) {
  const pairingCode = options.pairingCode || randomBytes(9).toString('base64url');
  if (pairingCode.length < 12 || pairingCode.length > 128) throw new Error('LAN_PAIRING_CODE 必须为 12–128 个字符');
  const cookie = randomBytes(32).toString('hex');
  const allowedHosts = new Set(['localhost', '127.0.0.1', ...options.addresses].map((addr) => `${addr}:${options.port}`));
  const streams = new Set<ServerResponse>();
  const rooms = new Map<string, LanRoomInfo>();
  let discovery: Promise<LanRoomInfo[]> | undefined;
  let attempts = 0;
  let nextWindow = 0;

  const update = (snapshot: ReturnType<LanSession['snapshot']>) => {
    const frame = `event: status\ndata: ${JSON.stringify(snapshot)}\n\n`;
    for (const stream of streams) if (!stream.write(frame)) stream.end();
  };
  session.on('status', update);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const host = req.headers.host ?? '';
      if (!allowedHosts.has(host)) throw new HttpError(403, '请使用控制台显示的局域网地址');
      const origin = `http://${host}`;
      if (req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, '不允许跨站访问');
      const url = new URL(req.url ?? '/', origin);
      if (url.origin !== origin) throw new HttpError(400, '无效的请求地址');
      const path = url.pathname;
      const local = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1';
      if (req.method === 'GET') {
        if (path === '/health') return json(res, 200, { ok: true, modelConfigured: options.modelConfigured });
        if (path === '/lan' || path === '/lan/') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(LAN_HTML);
          return;
        }
        if (path === '/lan/app.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
          res.end(LAN_SCRIPT);
          return;
        }
      }
      if (req.method === 'POST' && path === '/lan/auth') {
        const input = await body(req);
        if (!local) {
          if (Date.now() > nextWindow) { nextWindow = Date.now() + 60_000; attempts = 0; }
          if (++attempts > 20) throw new HttpError(429, '尝试次数过多，请一分钟后再试');
          const supplied = Buffer.from(typeof input.code === 'string' ? input.code.trim() : '');
          const expected = Buffer.from(pairingCode);
          if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
            throw new HttpError(401, '请输入本机页面上的配对码');
          }
        }
        res.setHeader('Set-Cookie', `lan-session=${cookie}; HttpOnly; SameSite=Strict; Path=/lan`);
        return json(res, 200, { ok: true, local });
      }
      const authenticated = req.headers.cookie?.split(';').some((item) => item.trim() === `lan-session=${cookie}`);
      if (!authenticated) throw new HttpError(401, '请先配对');

      if (req.method === 'GET') {
        if (path === '/lan/status') return json(res, 200, { ...session.snapshot(), local });
        if (path === '/lan/pair' && local) return json(res, 200, { code: pairingCode });
        if (path === '/lan/presets') return json(res, 200, PRESET_DECKS.map(({ id, investigatorNameZh, roleLabelZh }) => ({
          id, name: investigatorNameZh, role: roleLabelZh,
        })));
        if (path === '/lan/discover') {
          discovery ??= discoverLanRooms().finally(() => { discovery = undefined; });
          const found = await discovery;
          rooms.clear();
          for (const room of found) rooms.set(room.id, room);
          return json(res, 200, found);
        }
        if (path === '/lan/events') {
          if (streams.size >= 16) throw new HttpError(429, '已连接的陪玩页面太多');
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
          streams.add(res);
          const keepalive = setInterval(() => { if (!res.write(': heartbeat\n\n')) res.end(); }, 15_000);
          res.on('close', () => { clearInterval(keepalive); streams.delete(res); });
          res.write(`event: status\ndata: ${JSON.stringify(session.snapshot())}\n\n`);
          return;
        }
      }
      if (req.method === 'POST') {
        const input = await body(req);
        switch (path) {
          case '/lan/join': {
            const name = text(input.name, 'AI 昵称', 20);
            let room = typeof input.roomId === 'string' ? rooms.get(input.roomId) : undefined;
            if (!room) {
              const address = text(input.address, '主持人地址', 15);
              if (!isLanAddress(address)) throw new HttpError(400, '请输入局域网 IPv4 地址');
              const port = input.port ?? GAME_PORT;
              if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, '无效的端口');
              room = (await discoverLanRooms(address)).find((candidate) => candidate.port === port);
              if (!room) throw new HttpError(404, '此地址没有广播中的游戏房间，无法确认客户端版本');
            }
            await session.joinRoom(room, name);
            break;
          }
          case '/lan/deck': await session.setDeck(text(input.id, '预设牌组', 60)); break;
          case '/lan/seat':
            if (typeof input.seat !== 'number') throw new HttpError(400, '无效的座位编号');
            await session.claimSeat(input.seat);
            break;
          case '/lan/ready':
            if (typeof input.ready !== 'boolean') throw new HttpError(400, '无效的准备状态');
            await session.setReady(input.ready);
            break;
          case '/lan/mode':
            if (input.mode !== 'auto' && input.mode !== 'suggest' && input.mode !== 'paused') throw new HttpError(400, '无效的陪玩模式');
            session.setMode(input.mode);
            break;
          case '/lan/confirm': await session.confirmSuggestion(text(input.id, '建议编号', 60)); break;
          case '/lan/chat': await session.chat(text(input.message, '战术消息', 1000)); break;
          case '/lan/resync': session.resync(); break;
          case '/lan/leave': session.leave(); break;
          default: throw new HttpError(404, '找不到这个操作');
        }
        return json(res, 200, session.snapshot());
      }
      throw new HttpError(404, '找不到这个页面');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof HttpError)) console.error('[LAN HTTP]', message);
      if (!res.headersSent) json(res, error instanceof HttpError ? error.status : 409, {
        error: /^(\/lan\/chat)$/.test(req.url ?? '') && !(error instanceof HttpError) ? '战术模型未能回复，请稍后重试或检查模型配置。' : message,
      });
      else res.end();
    }
  };
}
