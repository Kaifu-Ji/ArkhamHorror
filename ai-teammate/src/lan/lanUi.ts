export const LAN_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>局域网陪玩台 · 诡镇奇谈</title>
<style>
:root{color-scheme:dark;--ground:#242831;--panel:#2e3440;--raised:#353b49;--line:#515a68;--text:#f4f4f0;--muted:#c0c6d1;--accent:#c5d691;--focus:#e1eead;--danger:#ffb6ab}
*{box-sizing:border-box}body{margin:0;background:var(--ground);color:var(--text);font:1rem/1.6 "Microsoft YaHei UI","PingFang SC",system-ui,sans-serif}
[hidden]{display:none!important}
main{max-width:76rem;margin:auto;padding:clamp(1rem,3vw,2.4rem)}
header{display:flex;align-items:flex-end;justify-content:space-between;gap:1rem;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:1rem;margin-bottom:1.6rem}
h1,h2,p{margin:0}h1{font-size:clamp(1.7rem,4vw,2.6rem);line-height:1.2;font-weight:720;letter-spacing:-.03em}h2{font-size:1.15rem}p,small{overflow-wrap:anywhere}small,.muted{color:var(--muted)}
header p{color:var(--muted);margin-top:.35rem}#connection{font-weight:680;min-width:6.5rem;color:var(--accent)}
.board{display:grid;grid-template-columns:minmax(18rem, .85fr) minmax(0,1.35fr);gap:clamp(1rem,3vw,2rem);align-items:start}
.column{min-width:0;display:grid;gap:1rem}
.module{background:var(--panel);border:1px solid var(--line);border-radius:.5rem;padding:clamp(.85rem,2.4vw,1.4rem)}
.module > * + *{margin-top:.85rem}
.row{display:flex;gap:.55rem;align-items:center;flex-wrap:wrap}.row > input,.row > select{flex:1;min-width:7rem}
.pair > div{flex:1;min-width:8rem}.pair > div:last-child{flex:.45}
label{display:block;color:var(--muted);font-size:.875rem;margin-bottom:.18rem}
input,select,textarea,button{font:inherit;border:1px solid var(--line);border-radius:.3rem;min-height:44px;padding:.45rem .65rem}
input,select,textarea{width:100%;background:var(--ground);color:var(--text)}textarea{resize:vertical;min-height:4rem}
button{color:var(--text);background:var(--raised);font-size:.9rem;font-weight:650;cursor:pointer}
button:hover:not(:disabled){border-color:var(--accent);background:#414b50}button:disabled{opacity:.55;cursor:not-allowed}
button.primary{background:var(--accent);color:#20271a;border-color:transparent}button.primary:hover:not(:disabled){background:var(--focus)}
:focus-visible{outline:2px solid var(--focus);outline-offset:3px}
::placeholder{color:var(--muted);opacity:1}
summary{cursor:pointer;min-height:44px;display:list-item;padding:.5rem 0;font-weight:680}details:not([open]) > summary{margin-bottom:0}
ul,ol{list-style:none;padding:0;margin:0}li{overflow-wrap:anywhere;padding:.35rem 0}li+li{border-top:1px solid var(--line)}
.chat{height:clamp(12rem,34vh,24rem);overflow:auto;border-block:1px solid var(--line);padding:.6rem 0}
.chat li{padding:.55rem .15rem;white-space:pre-wrap}.chat strong{display:block;color:var(--accent);font-size:.85rem}
.telemetry{font-variant-numeric:tabular-nums;color:var(--muted);font-size:.86rem}
.alert{color:var(--danger);min-height:1.25rem}.alert:empty{min-height:0;margin:0}
#pairing{max-width:28rem}#pairCode{font-family:ui-monospace,monospace;user-select:all;overflow-wrap:anywhere}
#pending{border-block:1px solid var(--line);padding:.65rem 0}
@media(max-width:720px){.board{grid-template-columns:minmax(0,1fr)}.board.joined .tactics{grid-row:1}header{margin-bottom:1rem}#connection{min-width:0}}
</style>
<script src="/lan/app.js" defer></script>
</head>
<body>
<!-- THESIS: the AI teammate has one visible seat at the table, not a second game board.
OWN-WORLD: the existing Arkham slate table and green active controls.
STORY: join, pick a seat and ready; then talk or confirm actions without leaving the table.
FIRST VIEWPORT: room roster beside tactical chat; on a phone the joined room moves below chat.
FORM: a split-view companion extending the game's existing visual language. -->
<main>
<header><div><h1>局域网陪玩台</h1><p>诡镇奇谈 · 桌面版 AI 队友</p></div><div id="connection" role="status">正在连接陪玩台…</div></header>
<section class="module" id="pairing" hidden>
  <h2>配对这个设备</h2><p class="muted">在主持电脑打开本机陪玩台，查看手机配对码。</p>
  <form id="pairForm"><label for="pairInput">配对码</label><div class="row"><input id="pairInput" required maxlength="128" autocomplete="off" autocapitalize="off"><button class="primary">配对</button></div></form>
</section>
<p id="error" class="alert" role="alert"></p>
<div class="board" id="board" hidden>
 <div class="column">
  <details class="module" id="roomPanel" open><summary>房间与座位</summary>
    <div id="joinControls">
      <button id="discover" class="primary" type="button">扫描局域网房间</button>
      <p class="muted" id="scanNote" role="status">也可直接输入主持电脑的 IPv4 地址。</p>
      <label for="rooms">发现的房间</label><select id="rooms"><option value="">手动填写地址</option></select>
      <form id="joinForm">
        <div class="row pair"><div><label for="address">主持人 IP</label><input id="address" placeholder="192.168.1.23" maxlength="15" inputmode="decimal"></div>
        <div><label for="port">TCP 端口</label><input id="port" type="number" value="47631" min="1" max="65535" required></div></div>
        <label for="nickname">AI 昵称</label><div class="row"><input id="nickname" value="AI队友" maxlength="20" required><button>加入房间</button></div>
      </form>
    </div>
    <div id="roomControls" hidden>
      <h2 id="roomTitle"></h2><ul id="members" aria-label="房间成员"></ul>
      <div id="lobbyControls">
        <label for="deck">调查员与牌组</label><div class="row"><select id="deck"><option value="auto">智能配对</option></select><button id="setDeck" type="button">设置牌组</button></div>
        <label for="seat">座位</label><div class="row"><select id="seat"></select><button id="claim" type="button">确认座位</button></div>
        <p id="deckProblem" class="alert"></p>
      </div>
      <div class="row"><button id="ready" class="primary" type="button">标记准备</button><button id="resync" type="button" hidden>同步牌局</button><button id="leave" type="button">离开房间</button></div>
    </div>
  </details>
  <details class="module" id="phonePanel" hidden><summary>手机与 iPad 配对</summary>
    <p class="muted">打开同一局域网内的陪玩台地址，并输入此码。只与你信任的玩家共享；拥有配对码的人可控制 AI 队友。</p>
    <button id="showPair" type="button">显示配对码</button><p id="pairCode" role="status"></p>
  </details>
 </div>
 <div class="column tactics">
  <section class="module" aria-labelledby="tactical"><div class="row"><h2 id="tactical">战术聊天</h2><span class="telemetry" id="telemetry"></span></div>
    <div class="row"><label for="mode">陪玩模式</label><select id="mode"><option value="suggest">仅提建议</option><option value="auto">自动协战</option><option value="paused">暂停</option></select></div>
    <p id="activity" class="muted" role="status"></p>
    <div id="pending" hidden><strong id="suggestion"></strong><p id="reason"></p><button id="confirm" class="primary" type="button">确认行动</button></div>
    <ol id="chat" class="chat" role="log" aria-label="战术聊天记录"></ol>
    <div class="row" id="chips"><button type="button">我们怎么分工？</button><button type="button">下一步优先做什么？</button><button type="button">记住：我负责拿线索，你负责处理敌人。</button></div>
    <form id="chatForm"><label for="message">给 AI 队友发消息</label><textarea id="message" maxlength="1000" required placeholder="例如：我去拿线索，你负责处理敌人。"></textarea><button class="primary" id="send">发送</button></form>
  </section>
  <details class="module"><summary>回合摘要与最近行动</summary><p id="lastReason" class="muted"></p><ul id="timeline" aria-label="行动记录"></ul></details>
 </div>
</div>
</main></body></html>`;

export const LAN_SCRIPT = String.raw`
const $ = (id) => document.getElementById(id);
let status, data = [], stream, lastChat = '', seatKey = '', picked;
const labels = {offline:'尚未入房', joining:'正在加入…', lobby:'房间已连接', playing:'牌局进行中', reconnecting:'正在重连…'};
const activities = {idle:'等待下一条消息或牌局提示', thinking_l1:'L1 正在判断', planning_l2:'L2 正在制定策略', awaiting_confirm:'建议已就绪，等你确认', awaiting_human:'等待你操作剧情/推进/先手', paused_unsupported:'此提示需手动处理', error:'请查看错误信息'};
const problem = (message) => { $('error').textContent = message || ''; };
async function request(path, body) {
  const res = await fetch('/lan/' + path, body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  const response = await res.json();
  if (!res.ok) throw new Error(response.error || '请求未完成');
  return response;
}
function action(button, handler) {
  button.disabled = true; problem('');
  Promise.resolve().then(handler).catch((e) => problem(e.message)).finally(() => { button.disabled = false; if (status) render(status); });
}
function option(value, label) { return new Option(label, value); }
function list(id, values) {
  $(id).replaceChildren(...values.map((text) => {
    const li = document.createElement('li'); li.textContent = text; return li;
  }));
}
function render(next) {
  const wasJoined = status?.connection === 'lobby' || status?.connection === 'playing';
  const joined = next.connection === 'lobby' || next.connection === 'playing';
  status = next;
  $('connection').textContent = labels[next.connection] || next.connection;
  $('board').classList.toggle('joined', joined);
  if (!wasJoined && joined && matchMedia('(max-width: 720px)').matches) $('roomPanel').open = !next.self?.ready;
  if (wasJoined && !joined && next.connection === 'offline') $('roomPanel').open = true;
  if (next.self?.ready && matchMedia('(max-width: 720px)').matches && $('roomPanel').dataset.ready !== 'yes') $('roomPanel').open = false;
  $('roomPanel').dataset.ready = next.self?.ready ? 'yes' : 'no';
  $('joinControls').hidden = next.connection !== 'offline';
  $('roomControls').hidden = next.connection === 'offline';
  $('lobbyControls').hidden = next.connection !== 'lobby';
  $('ready').hidden = next.connection !== 'lobby';
  $('ready').textContent = next.self?.ready ? '取消准备' : '标记准备';
  $('resync').hidden = next.connection !== 'playing' || !next.player;
  $('roomTitle').textContent = next.room?.title || next.endpoint?.title || '等待主持人…';
  list('members', (next.room?.members || []).map((member) => member.name + (member.host ? ' · 主持人' : '') +
    (member.seat >= 0 ? ' · 座位 ' + (member.seat + 1) : ' · 未入座') + (member.ready ? ' · 已准备' : '') + (member.deck ? ' · ' + member.deck : '')));
  $('deckProblem').textContent = next.deckProblem || '';
  const signature = JSON.stringify([next.room?.seats, next.self?.seat, next.room?.members.map((m) => [m.id,m.seat])]);
  if (signature !== seatKey) {
    seatKey = signature;
    $('seat').replaceChildren(...Array.from({length:Math.min(next.room?.seats || 0, 32)}, (_, i) => {
      const occupant = next.room.members.find((member) => member.seat === i && member.id !== next.self?.id);
      const choice = option(String(i), '座位 ' + (i + 1) + (occupant ? ' · ' + occupant.name : ''));
      choice.disabled = !!occupant; return choice;
    }));
    const open = Array.from($('seat').options).find((item) => !item.disabled);
    if (next.self?.seat >= 0) $('seat').value = String(next.self.seat);
    else if (open) $('seat').value = open.value;
  }
  if (next.deck !== picked) { picked = next.deck; $('deck').value = next.deck || 'auto'; }
  $('mode').value = next.mode;
  $('activity').textContent = [next.phase, next.round ? '第 ' + next.round + ' 轮' : '', next.error || (next.mode === 'paused' ? '已暂停自动决策' : activities[next.activity])].filter(Boolean).join(' · ');
  const telemetry = next.telemetry;
  $('telemetry').textContent = telemetry ? [telemetry.tier, telemetry.model, telemetry.latencyMs + ' ms',
    telemetry.usage ? (telemetry.usage.inputTokens ?? '—') + ' 入 / ' + (telemetry.usage.outputTokens ?? '—') + ' 出' : ''].filter(Boolean).join(' · ') : '等待决策';
  $('pending').hidden = !next.pending;
  $('suggestion').textContent = next.pending?.label || '';
  $('reason').textContent = next.pending?.reasoning || '';
  $('lastReason').textContent = next.lastReasoning ? '最近判断 · ' + next.lastReasoning : '仍无行动记录。';
  const timeline = [...next.summaries.map((s) => [s.timestamp, s.summaryZh]),
    ...next.actions.map((a) => [a.timestamp, a.tier + ' · ' + a.compactZh])];
  list('timeline', timeline.sort(([a],[b]) => b.localeCompare(a)).map(([,entry]) => entry));
  const chat = $('chat');
  const chatKey = next.chat.map((m) => m.id).join('|');
  if (chatKey !== lastChat || !chat.children.length) {
    const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 60;
    lastChat = chatKey;
    chat.replaceChildren(...next.chat.map((message) => {
      const li = document.createElement('li'), speaker = document.createElement('strong');
      speaker.textContent = message.role === 'user' ? '你' : message.role === 'system' ? '系统' : 'AI 队友';
      li.append(speaker, document.createTextNode(message.content)); return li;
    }));
    if (!next.chat.length) list('chat', ['还没有战术消息。可以先说说你想怎么分工。']);
    if (stick) chat.scrollTop = chat.scrollHeight;
  }
}
async function start(initial) {
  $('pairing').hidden = true; $('board').hidden = false; $('phonePanel').hidden = !initial.local;
  render(initial);
  const decks = await request('presets');
  $('deck').replaceChildren(option('auto','智能配对'), ...decks.map((deck) => option(deck.id, deck.name + ' · ' + deck.role)));
  $('deck').value = status.deck || 'auto';
  stream?.close();
  stream = new EventSource('/lan/events');
  stream.addEventListener('status', (event) => render(JSON.parse(event.data)));
  stream.onerror = () => { $('connection').textContent = '正在重连陪玩台…'; };
}
$('pairForm').onsubmit = (event) => {
  event.preventDefault();
  action(event.submitter, async () => {
    await request('auth', {code:$('pairInput').value});
    $('pairInput').value = '';
    await start(await request('status'));
  });
};
$('showPair').onclick = () => action($('showPair'), async () => { $('pairCode').textContent = (await request('pair')).code; });
$('discover').onclick = () => action($('discover'), async () => {
  $('scanNote').textContent = '正在扫描…';
  try {
    data = await request('discover');
    $('rooms').replaceChildren(option('', '手动填写地址'), ...data.map((r) =>
      option(r.id, r.title + ' · ' + r.host + (r.playing ? ' · 已开局' : ' · ' + r.members + ' 位成员'))));
    $('rooms').value = data.find((room) => !room.playing)?.id || '';
    $('rooms').onchange();
    $('scanNote').textContent = data.length ? '发现 ' + data.length + ' 个房间' : '未发现房间，可试试手动地址。';
  } catch (e) { $('scanNote').textContent = '扫描未完成。'; throw e; }
});
$('rooms').onchange = () => {
  const room = data.find((r) => r.id === $('rooms').value);
  if (room) { $('address').value = room.address; $('port').value = room.port; }
};
for (const id of ['address','port']) $(id).oninput = () => { $('rooms').value = ''; };
$('joinForm').onsubmit = (event) => {
  event.preventDefault();
  action(event.submitter, async () => render(await request('join', {
    roomId:$('rooms').value, address:$('address').value, port:Number($('port').value), name:$('nickname').value
  })));
};
function post(button, path, input) { action(button, async () => render(await request(path, input))); }
$('mode').onchange = () => post($('mode'), 'mode', {mode:$('mode').value});
$('setDeck').onclick = () => post($('setDeck'), 'deck', {id:$('deck').value});
$('claim').onclick = () => { if ($('seat').value !== '') post($('claim'), 'seat', {seat:Number($('seat').value)}); };
$('ready').onclick = () => post($('ready'), 'ready', {ready:!status.self?.ready});
$('leave').onclick = () => post($('leave'), 'leave', {});
$('resync').onclick = () => post($('resync'), 'resync', {});
$('confirm').onclick = () => post($('confirm'), 'confirm', {id:status.pending?.id});
$('chips').onclick = (event) => {
  if (event.target.tagName !== 'BUTTON') return;
  $('message').value = event.target.textContent; $('message').focus();
};
$('chatForm').onsubmit = (event) => {
  event.preventDefault();
  const message = $('message').value;
  action($('send'), async () => {
    render(await request('chat', {message}));
    if ($('message').value === message) $('message').value = '';
  });
};
(async () => {
  try { await start(await request('status')); }
  catch {
    try { await request('auth', {}); await start(await request('status')); }
    catch { $('pairing').hidden = false; $('connection').textContent = '等待配对'; }
  }
})();
`;
