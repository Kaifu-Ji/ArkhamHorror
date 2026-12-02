import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export const DISCOVERY_PORT = 47630;
export const GAME_PORT = 47631;
export const DISCOVERY_QUERY = 'AHLAN?1';

export interface LanRoomInfo {
  id: string;
  title: string;
  host: string;
  kind: 'game';
  newGame: boolean;
  playing: boolean;
  members: number;
  seats: number;
  ver: string;
  port: number;
  addrs: string[];
  address: string;
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isLanAddress(address: string): boolean {
  if (!isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function parseBeacon(raw: Buffer, address: string): LanRoomInfo | null {
  if (!isLanAddress(address) || raw.length > 8192) return null;
  let value: unknown;
  try { value = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!object(value)) return null;
  const { k, id, title, host, kind, newGame, playing, members, seats, ver, port, addrs } = value;
  if (k !== 'ahlan1' || kind !== 'game' ||
      typeof id !== 'string' || !id || typeof title !== 'string' || typeof host !== 'string' ||
      typeof ver !== 'string' || !ver || ver.length > 256 ||
      typeof newGame !== 'boolean' || typeof playing !== 'boolean' ||
      typeof members !== 'number' || !Number.isInteger(members) || members < 0 ||
      typeof seats !== 'number' || !Number.isInteger(seats) || seats < 1 ||
      typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !Array.isArray(addrs)) return null;
  return {
    id, title, host, kind, newGame, playing, members, seats, ver, port, address,
    addrs: addrs.filter((addr): addr is string => typeof addr === 'string' && isLanAddress(addr)),
  };
}

export function discoverLanRooms(address?: string, timeoutMs = 900): Promise<LanRoomInfo[]> {
  if (address && !isLanAddress(address)) return Promise.reject(new Error('请输入本机或局域网 IPv4 地址'));
  const targets = new Set(address ? [address] : ['127.0.0.1', '255.255.255.255']);
  if (!address) {
    for (const interfaces of Object.values(networkInterfaces())) {
      for (const it of interfaces ?? []) {
        if (it.family !== 'IPv4' || it.internal || !isLanAddress(it.address)) continue;
        const mask = it.netmask.split('.').map(Number);
        targets.add(it.address.split('.').map((part, i) => Number(part) | (255 ^ mask[i])).join('.'));
      }
    }
  }
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const rooms = new Map<string, LanRoomInfo>();
    let sendError: Error | undefined;
    let sent = false;
    const timer = setTimeout(() => {
      socket.close();
      if (!sent && sendError) reject(sendError);
      else resolve([...rooms.values()]);
    }, timeoutMs);
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.close();
      reject(error);
    });
    socket.on('message', (message, peer) => {
      const room = parseBeacon(message, peer.address);
      if (!room || (address && room.address !== address)) return;
      const existing = rooms.get(room.id);
      if (!existing || room.address === '127.0.0.1') rooms.set(room.id, room);
    });
    socket.bind(0, () => {
      if (!address) socket.setBroadcast(true);
      for (const target of targets) {
        socket.send(DISCOVERY_QUERY, DISCOVERY_PORT, target, (error) => {
          if (error) sendError = error;
          else sent = true;
        });
      }
    });
  });
}
