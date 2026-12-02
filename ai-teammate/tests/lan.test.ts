import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { DecisionRouter } from '../src/brain/decisionRouter.js';
import { SystemOneClient } from '../src/brain/systemOneClient.js';
import { createSystem2Client } from '../src/brain/systemTwoClient.js';
import { loadConfig } from '../src/config.js';
import { CardDb } from '../src/data/cardDb.js';
import { PRESET_DECKS } from '../src/data/presetDecks.js';
import { DecisionLogger } from '../src/memory/decisionLogger.js';
import { TacticalMemoryStore } from '../src/memory/tacticalMemory.js';
import { parseBeacon } from '../src/lan/lanDiscovery.js';
import { CHUNK, ChunkReader, encodeChunks, encodeFrame, FrameReader, HELLO } from '../src/lan/lanLink.js';
import { LanSession, packDeck } from '../src/lan/lanSession.js';
import { adaptLanState, lanAnswerRequest } from '../src/lan/lanStateAdapter.js';

const beacon = {
  k: 'ahlan1', id: 'lan-fake123', title: '狂热之夜', host: '主持人', kind: 'game',
  newGame: true, playing: false, members: 1, seats: 4, ver: 'desktop|core|p1|p2',
  port: 47631, addrs: ['192.168.10.2', '1.1.1.1'],
};
const beaconJson = (value: unknown) => Buffer.from(JSON.stringify(value));

test('beacon trusts the responding LAN address, preserves the version, and rejects invalid offers', () => {
  const parsed = parseBeacon(beaconJson(beacon), '127.0.0.1');
  assert.equal(parsed?.address, '127.0.0.1');
  assert.equal(parsed?.ver, beacon.ver);
  assert.deepEqual(parsed?.addrs, ['192.168.10.2']);
  assert.equal(parseBeacon(beaconJson(beacon), '8.8.8.8'), null);
  assert.equal(parseBeacon(beaconJson({ ...beacon, kind: 'sync' }), '127.0.0.1'), null);
  assert.equal(parseBeacon(beaconJson({ ...beacon, port: 65536 }), '127.0.0.1'), null);
  assert.equal(parseBeacon(Buffer.from('{'), '127.0.0.1'), null);
});

test('TCP parser accepts split frames and zero-length heartbeats; chunk reader reassembles gzip in index order', () => {
  const hello = encodeFrame(HELLO, Buffer.from('{}'));
  assert.deepEqual([...hello], [3, 0, 0, 0, 1, 123, 125]);
  const reader = new FrameReader();
  const frames: Buffer[] = [];
  const bytes = Buffer.concat([hello, Buffer.alloc(4), hello]);
  for (const byte of bytes) reader.push(Buffer.of(byte), (frame) => frames.push(frame));
  assert.deepEqual(frames.map((frame) => frame.length), [3, 0, 3]);
  assert.throws(() => reader.push(Buffer.from([1, 0, 128, 0]), () => {}), /length/);

  const state = { payload: randomBytes(3400).toString('hex') };
  const chunks = encodeChunks(state, 0x12345678);
  assert.ok(chunks.length > 2);
  assert.deepEqual([...chunks[0].subarray(0, 8)], [0x78, 0x56, 0x34, 0x12, 0, 0, chunks.length, 0]);
  const assembler = new ChunkReader();
  let result: unknown;
  for (const chunk of chunks.toReversed()) result = assembler.push(chunk);
  assert.deepEqual(result, state);
  assert.throws(() => assembler.push(Buffer.alloc(9)), /header/);
});

const player = 'dea76ef6-eaf0-431a-a465-5bd1a2e725f6';
const gameId = 'cddc5536-0d8c-4980-a346-e6001fe2e3e1';
function table(seq: number, withQuestion: boolean) {
  const game = {
    phase: 'InvestigationPhase', gameState: { tag: 'IsActive' }, activeInvestigatorId: '01002',
    turnPlayerInvestigatorId: '01002', activePlayerId: player, scenarioSteps: 14,
    investigators: { '01002': { id: '01002', playerId: player, cardCode: '01002', resources: 5, hand: [], location: 'study' } },
    locations: { study: { id: 'study', cardCode: '01111', revealed: true, shroud: 2, clues: 2 } },
    enemies: { rat: { id: 'rat', cardCode: '01084', damage: 1, placement: { tag: 'AtLocation', contents: 'study' } } },
    assets: {}, acts: { a: { id: 'a', cardCode: '01108', sequence: { step: 1, side: 'A' } } },
    agendas: { a: { id: 'a', cardCode: '01105', doom: 1, doomThreshold: 3 } },
    mode: { That: { id: '01104', chaosBag: { chaosTokens: [{ id: 'zero', face: 'Zero' }] } } },
    skillTest: { investigator: '01002', difficulty: 2, revealedChaosTokens: [{ id: 'zero', face: 'Zero' }] },
    question: withQuestion ? { [player]: { tag: 'ChooseOne', choices: [{ tag: 'Label', label: '继续' }] } } : {},
  };
  return { id: gameId, player, seq, rev: seq + 10, round: 1, view: { game } };
}

test('OnlineView adapter preserves the complete public projection and maps sanctioned answer RPCs', () => {
  const wire = table(5, true);
  const state = adaptLanState(wire);
  assert.deepEqual(state.game, { ...wire.view.game, id: gameId });
  assert.throws(() => adaptLanState({ ...wire, view: { game: { ...wire.view.game, investigators: undefined } } }), /investigators/);
  const meta = { player, seq: 5, auto: false };
  assert.deepEqual(lanAnswerRequest(state, { tag: 'Answer', contents: { choice: 2, playerId: player, questionVersion: 14 } }, false),
    { method: 'choice', args: { ...meta, index: 2, follow: false } });
  assert.deepEqual(lanAnswerRequest(state, { tag: 'OrderedAnswer', contents: { choices: [1, 0], playerId: player, questionVersion: 14 } }, false),
    { method: 'answer', args: { ...meta, follow: false, answer: { tag: 'OrderedAnswer', contents: { choices: [1, 0], playerId: player, questionVersion: null } } } });
  assert.deepEqual(lanAnswerRequest(state, { tag: 'PaymentAmountsAnswer', contents: { amounts: { a: 2 }, playerId: player, questionVersion: 14 } }, false),
    { method: 'amounts', args: { ...meta, values: { a: 2 } } });
  const deck = PRESET_DECKS[1].decklist;
  assert.deepEqual(lanAnswerRequest(state, { tag: 'DeckListAnswer', deckList: deck, playerId: player }, false),
    { method: 'selectDeck', args: { ...meta, deck } });
  assert.deepEqual(lanAnswerRequest(state, { tag: 'CampaignStepAnswer', contents: { tag: 'UpgradeDeckStep' } }, false),
    { method: 'continue', args: meta });
  assert.deepEqual(JSON.parse(gunzipSync(Buffer.from(packDeck(deck), 'base64')).toString('utf8')), deck);
});

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail('condition not reached');
}

test('guest joins with beacon version, waits for room after ACK, carries agreements, and rejects stale confirmations', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'arkham-lan-'));
  const config = loadConfig();
  config.system1.enabled = false;
  config.system2.azureFoundry.endpoint = '';
  config.system2.provider = 'azure-foundry';
  const db = new CardDb({ cardsEnPath: config.cardsEnPath, localesEnDir: config.localesEnDir });
  const memory = new TacticalMemoryStore(dir);
  const brain = new DecisionRouter(config, new SystemOneClient(config.system1), createSystem2Client(config.system2), memory, new DecisionLogger(dir));
  const session = new LanSession(brain, db, memory, { l0ActionDelayMs: 0, actionDelayMs: 0 });
  const guest = { id: session.peerId, name: 'AI队友', host: false, ready: false, seat: -1, inv: '', deck: '' };
  const requests: Array<Record<string, unknown>> = [];
  let version: unknown;
  let seq = 5;
  let answer = false;
  let packed: unknown;
  let send: (msg: unknown) => void = () => assert.fail('not connected');
  let nextId = 0;
  const start = () => send({ t: 'evt', m: 'start', id: 0, a: { game: gameId, seats: [{ owner: guest.id, player }] } });
  const host = createServer((socket) => {
    const frames = new FrameReader(), chunks = new ChunkReader();
    send = (msg) => {
      for (const chunk of encodeChunks(msg, ++nextId)) socket.write(encodeFrame(CHUNK, chunk));
    };
    const publish = () => send({ t: 'lan', m: 'room', id: 0, a: {
      code: '127.0.0.1', game: '', title: beacon.title, playing: false, seats: 2,
      members: [{ id: beacon.id, name: 'Host', host: true, ready: true, seat: 0, inv: '01001', deck: 'Roland' }, guest],
      plans: [],
    } });
    socket.on('data', (data) => frames.push(data, (frame) => {
      if (frame[0] === HELLO) {
        version = JSON.parse(frame.subarray(1).toString('utf8')).ver;
        socket.write(encodeFrame(HELLO, beaconJson({ ok: true, id: beacon.id, error: '' })));
        publish();
      } else if (frame[0] === CHUNK) {
        const msg = chunks.push(frame.subarray(1)) as { t: string; m: string; id: number; a: Record<string, unknown> } | undefined;
        if (!msg) return;
        requests.push(msg);
        if (msg.m === 'set') {
          if (typeof msg.a.deckData === 'string') packed = JSON.parse(gunzipSync(Buffer.from(msg.a.deckData, 'base64')).toString('utf8'));
          const { deckData: _, ...fields } = msg.a;
          Object.assign(guest, fields);
          send({ t: 'lan', m: 'ack', id: msg.id });
          setTimeout(publish, 20);
        } else if (msg.m === 'open' || msg.m === 'choice') {
          if (msg.m === 'choice') { answer = true; seq++; }
          send({ t: 'res', m: msg.m, id: msg.id, a: table(seq, !answer) });
        }
      }
    }));
    t.after(() => socket.destroy());
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  t.after(() => { session.leave(); host.close(); rmSync(dir, { recursive: true, force: true }); });
  const bound = host.address();
  assert.ok(bound && typeof bound !== 'string');
  const room = parseBeacon(beaconJson({ ...beacon, port: bound.port }), '127.0.0.1');
  assert.ok(room);
  await session.joinRoom(room, guest.name);
  assert.equal(version, beacon.ver);
  await session.setDeck('daisy-seeker');
  assert.deepEqual(packed, PRESET_DECKS[1].decklist);
  await session.claimSeat(1);
  await session.setReady(true);
  assert.equal(session.snapshot().self?.ready, true);
  await session.chat('我打怪，你调查');
  assert.equal(session.snapshot().agreements.length, 1);
  start();
  await waitFor(() => Boolean(session.snapshot().pending));
  assert.equal(session.snapshot().agreements[0].summary, '我打怪，你调查');
  const stale = session.snapshot().pending!.id;
  seq = 4;
  send({ t: 'evt', m: 'changed', id: 0, a: { seq } });
  await waitFor(() => Boolean(session.snapshot().pending && session.snapshot().pending?.id !== stale));
  await assert.rejects(session.confirmSuggestion(stale), /建议已失效/);
  await session.confirmSuggestion(session.snapshot().pending!.id);
  assert.deepEqual(requests.find((msg) => msg.m === 'choice')?.a, { player, seq: 4, auto: false, index: 0, follow: false });
  assert.equal(session.snapshot().pending, undefined);
});
