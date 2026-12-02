import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { DecisionRouter } from '../brain/decisionRouter.js';
import { SystemOneClient } from '../brain/systemOneClient.js';
import { createSystem2Client } from '../brain/systemTwoClient.js';
import { loadConfig } from '../config.js';
import { CardDb } from '../data/cardDb.js';
import { DecisionLogger } from '../memory/decisionLogger.js';
import { TacticalMemoryStore } from '../memory/tacticalMemory.js';
import { isLanAddress } from './lanDiscovery.js';
import { createLanRoutes } from './lanRoutes.js';
import { LanSession } from './lanSession.js';

const config = loadConfig();
const port = Number(process.env.LAN_PORT || 3110);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('LAN_PORT 无效');
const addresses = [...new Set(Object.values(networkInterfaces()).flatMap((entries) =>
  (entries ?? []).filter((entry) => !entry.internal && isLanAddress(entry.address)).map((entry) => entry.address),
))];
const db = new CardDb({
  cardsEnPath: config.cardsEnPath, localesEnDir: config.localesEnDir,
  cardsZhPath: config.cardsZhPath, localesZhDir: config.localesZhDir,
});
const dataDir = path.resolve(process.env.LAN_DATA_DIR || 'data/lan');
const memory = new TacticalMemoryStore(dataDir);
const system2 = createSystem2Client(config.system2);
const brain = new DecisionRouter(config, new SystemOneClient(config.system1), system2, memory, new DecisionLogger(dataDir));
const session = new LanSession(brain, db, memory, config);
const server = createServer(createLanRoutes(session, {
  port, addresses, modelConfigured: system2.isConfigured, pairingCode: process.env.LAN_PAIRING_CODE,
}));
server.listen(port, '0.0.0.0', () => {
  console.log(`本机陪玩台：http://localhost:${port}/lan`);
  for (const address of addresses) console.log(`局域网陪玩台：http://${address}:${port}/lan`);
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    session.leave();
    server.close();
    server.closeAllConnections();
  });
}
