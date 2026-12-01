import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { loadConfig } from './config.js';
import { CardDb } from './data/cardDb.js';
import { PRESET_DECKS } from './data/presetDecks.js';
import { TacticalMemoryStore } from './memory/tacticalMemory.js';
import { DecisionLogger } from './memory/decisionLogger.js';
import { SystemOneClient } from './brain/systemOneClient.js';
import { createSystem2Client } from './brain/systemTwoClient.js';
import { DecisionRouter } from './brain/decisionRouter.js';
import { ArkhamApiClient } from './connector/arkhamApi.js';
import { SessionManager } from './connector/sessionManager.js';
import type { PlayMode } from './types/ai.js';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(payload);
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const cardDb = new CardDb({
    cardsEnPath: config.cardsEnPath,
    localesEnDir: config.localesEnDir,
    cardsZhPath: config.cardsZhPath,
    localesZhDir: config.localesZhDir,
  });

  const memoryStore = new TacticalMemoryStore(config.dataDir);
  const decisionLogger = new DecisionLogger(config.dataDir);
  const system1 = new SystemOneClient(config.system1);
  const system2 = createSystem2Client(config.system2);
  const router = new DecisionRouter(config, system1, system2, memoryStore, decisionLogger);
  const arkhamApi = new ArkhamApiClient(
    config.arkhamBaseUrl,
    config.botUsername,
    config.botEmail,
    config.botPassword,
  );
  const sessions = new SessionManager(
    config,
    arkhamApi,
    cardDb,
    router,
    memoryStore,
    decisionLogger,
  );

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    // Support both direct paths (/games/...) and /ai-api prefix (/ai-api/games/...)
    const pathname = url.pathname.replace(/^\/ai-api(?=\/|$)/, '') || '/';

    try {
      // GET /health
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          cardsLoadedEn: cardDb.sizeEn,
          cardsLoadedZh: cardDb.sizeZh,
          models: router.modelsInfo,
          system1Enabled: system1.isEnabled,
          system2Configured: system2.isConfigured,
        });
        return;
      }

      // GET /presets
      if (req.method === 'GET' && pathname === '/presets') {
        sendJson(res, 200, {
          presets: PRESET_DECKS.map((p) => ({
            id: p.id,
            investigatorCode: p.investigatorCode,
            investigatorNameZh: p.investigatorNameZh,
            investigatorNameEn: p.investigatorNameEn,
            role: p.role,
            roleLabelZh: p.roleLabelZh,
            summaryZh: p.summaryZh,
          })),
        });
        return;
      }

      // Match /games/:gameId[/action]
      const gameMatch = pathname.match(/^\/games\/([^/]+)(?:\/([^/]+))?$/);
      if (gameMatch) {
        const gameId = decodeURIComponent(gameMatch[1]);
        const action = gameMatch[2] || '';

        // GET /games/:gameId/status
        if (req.method === 'GET' && (action === '' || action === 'status')) {
          sendJson(res, 200, sessions.getStatus(gameId));
          return;
        }

        // GET /games/:gameId/events (SSE)
        if (req.method === 'GET' && action === 'events') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
            'Access-Control-Allow-Origin': '*',
          });
          sessions.addSseClient(gameId, res);
          const ping = setInterval(() => {
            try {
              res.write(': ping\n\n');
            } catch {
              clearInterval(ping);
            }
          }, 20_000);
          res.on('close', () => clearInterval(ping));
          return;
        }

        // GET /games/:gameId/logs
        if (req.method === 'GET' && action === 'logs') {
          sendJson(res, 200, sessions.getLogs(gameId));
          return;
        }

        // POST /games/:gameId/join
        if (req.method === 'POST' && action === 'join') {
          const body = await readJsonBody<{ presetDeckId?: string; mode?: PlayMode }>(req);
          const status = await sessions.joinGame(gameId, {
            presetDeckId: body.presetDeckId,
            mode: body.mode,
          });
          sendJson(res, 200, status);
          return;
        }

        // POST /games/:gameId/mode
        if (req.method === 'POST' && action === 'mode') {
          const body = await readJsonBody<{ mode?: PlayMode }>(req);
          if (!body.mode || !['auto', 'suggest', 'paused'].includes(body.mode)) {
            sendJson(res, 400, { error: 'Invalid mode (expected auto | suggest | paused)' });
            return;
          }
          const status = sessions.setMode(gameId, body.mode);
          sendJson(res, 200, status);
          return;
        }

        // POST /games/:gameId/chat
        if (req.method === 'POST' && action === 'chat') {
          const body = await readJsonBody<{ message?: string; mirrorToLog?: boolean }>(req);
          const message = body.message?.trim();
          if (!message) {
            sendJson(res, 400, { error: 'message is required' });
            return;
          }
          const result = await sessions.chat(gameId, message, body.mirrorToLog);
          sendJson(res, 200, result);
          return;
        }

        // POST /games/:gameId/confirm
        if (req.method === 'POST' && action === 'confirm') {
          const body = await readJsonBody<{ choiceIndex?: number }>(req);
          const status = await sessions.confirmSuggestion(gameId, body.choiceIndex);
          sendJson(res, 200, status);
          return;
        }

        // POST /games/:gameId/resync
        if (req.method === 'POST' && action === 'resync') {
          const status = await sessions.resync(gameId);
          sendJson(res, 200, status);
          return;
        }

        // DELETE /games/:gameId
        if (req.method === 'DELETE' && action === '') {
          sessions.leaveGame(gameId);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      sendJson(res, 404, { error: `Route not found: ${req.method} ${pathname}` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[HTTP] ${req.method} ${pathname} error:`, msg);
      sendJson(res, 500, { error: msg });
    }
  });

  server.listen(config.port, config.host, () => {
    console.log(
      `[ai-teammate] listening on http://${config.host}:${config.port} | EN cards: ${cardDb.sizeEn}, ZH cards: ${cardDb.sizeZh} | S1: ${system1.isEnabled ? system1.deploymentName : 'disabled'} | S2: ${system2.provider}/${system2.modelName} (${system2.isConfigured ? 'ready' : 'unconfigured'})`,
    );
  });

  const shutdown = () => {
    console.log('[ai-teammate] shutting down...');
    sessions.shutdownAll();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[ai-teammate] fatal startup error:', err);
  process.exit(1);
});
