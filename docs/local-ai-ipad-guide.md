# 本地 Docker + iPad 触屏客户端快速上手

桌面版 `/` 和 iPad 触屏版 `/touch/` 共用同一套规则服务器、登录和牌局。只需 Docker Compose v2 和 Node.js 24（含 npm），无需编译 Haskell。下列 PowerShell 命令均从仓库根目录执行。

## 1. 配置本地环境

首次部署复制示例；已有 `.env` 时跳过这条命令，不要覆盖现有数据库和 AI 配置：

```powershell
Copy-Item .env.example .env
```

- 在 `.env` 中按注释填写所选 AI 提供商的端点、模型和密钥。不要提交 `.env` 或把密钥放进 `VITE_*` 变量；这些变量会打包到浏览器端。
- 可选：设 `LOCAL_ZH_CARDS_DIR='D:/ArkhamHorrorLocal/cards'`，换成电脑上直接存放 `*.avif` 的现有目录，不需要复制卡图。容器只读挂载；未设置、或单张卡图缺失时，触屏版依次尝试中文 CDN、英文 CDN。使用 Docker Desktop 时，确保 Docker 可访问该磁盘。
- 升级时保留原来的 `POSTGRES_USER`、`POSTGRES_PASSWORD`、`POSTGRES_DB`。默认沿用名为 `arkham-local-ai_arkham_local_ai_pgdata` 的卷；若旧栈使用了其他卷名，请先确认旧卷的完整名称并设置 `ARKHAM_PGDATA_VOLUME`，避免误启空白数据库。

## 2. 构建并启动

```powershell
npm --prefix frontend ci
$env:VITE_TOUCH_URL = '/touch/'
npm --prefix frontend run build
Remove-Item Env:VITE_TOUCH_URL

npm --prefix frontend-touch ci
npm --prefix frontend-touch run build -- --base=/touch/

docker compose --env-file .env -f docker-compose.local-ai.yml config --quiet
docker compose --env-file .env -f docker-compose.local-ai.yml up -d --build
docker compose --env-file .env -f docker-compose.local-ai.yml ps
```

使用 Bash 时，桌面版构建命令写作 `VITE_TOUCH_URL=/touch/ npm --prefix frontend run build`。这是**构建时**配置，单独修改 `.env` 不会更新桌面版入口。两个构建目录均为只读挂载；更新前端后重新运行对应的构建命令。触屏版单独开发仍可在 `frontend-touch` 内运行 `npm run dev`，默认从 `http://localhost:3031/` 的根路径打开。

## 3. 在 iPad 上打开

1. 在电脑浏览器打开 `http://localhost:3080/`（桌面版）或 `http://localhost:3080/touch/`（触屏版）。
2. 电脑和 iPad 连上同一可信 Wi-Fi。用 `ipconfig` 查电脑当前网卡的 IPv4 地址，例如 `192.168.1.23`，在 iPad Safari 打开 `http://192.168.1.23:3080/touch/`。若访问不到，检查防火墙是否在专用网络允许该端口、Wi-Fi 是否隔离设备，以及 `.env` 是否修改了 `ARKHAM_WEB_PORT`。
3. 要添加桌面图标，从 Safari 的分享菜单选择「添加到主屏幕」。普通局域网 HTTP 不支持 Service Worker；若要缓存触屏应用外壳，需使用设备信任的 HTTPS（本机 `localhost` 也支持）。即使缓存了外壳，牌局仍需连接服务器。

两端均可在牌组页面一键导入六套 0 XP 预置牌组，包括佐伊；触屏版也可在牌局提示选择牌组时直接使用。体验 AI 协作时，请新建双人联机牌局，在牌桌打开「AI 队友」，选择智能配对后加入；等你选好调查员，它会选择互补搭档。若不需要场景教练建议，可在 `.env` 设置 `AI_COACH_RULES_ENABLED=false` 后重新运行启动命令。

### Godot 桌面版局域网陪玩

在 Windows 上使用 Node.js 24，从仓库根目录运行 `npm --prefix ai-teammate ci` 和 `npm --prefix ai-teammate run start:lan`。服务读取本地 `.env` 的模型配置，默认监听 TCP `3110`，与网页版服务独立。启动时会列出 `http://localhost:3110/lan` 和可用的局域网地址。

网页版与局域网陪玩台共用同一套 AI 决策：内部思考与记忆全程英文，只有与你的聊天、行动记录和回合播报用中文。`AI_DECISION_MODE` 默认 `full`（规则直通 → L1 → 英文 L2，任何模型失败都回退到确定性算法引擎的最高分选项，绝不误选结束回合）；设为 `hybrid` 只在危机、Boss/精英敌人、推进场景、遭遇抉择等关键节点调用 L2，设为 `heuristic` 则完全不调用模型（0 费用）。推荐 `SYSTEM2_REASONING_EFFORT=medium`、`SYSTEM2_MAX_TOKENS=4096`。

在桌面游戏里先创建局域网房间，然后用陪玩台扫描房间（或手输主持电脑 IP 和端口），加入、选牌组、入座，再标记准备。游戏由主持人开始。默认「仅提建议」，可切换到「自动协战」或「暂停」；未支持的游戏提示会暂停并显示原因。战术聊天只出现在陪玩台，不写入桌面游戏。

手机和 iPad 必须在同一可信局域网内：打开启动时显示的局域网地址，在本机陪玩台「手机与 iPad 配对」处查看配对码。配对设备可以操作 AI 队友。服务使用局域网 HTTP，不要将端口转发到互联网；若移动设备无法访问，只在 Windows 防火墙的专用网络范围内允许 TCP `3110`。

规则 API 和 WebSocket 通过同源 `/api/`，AI 请求和流式响应通过 `/ai-api/`，不必在 iPad 上单独配置地址。可先打开 `/health` 和 `/ai-api/health` 检查两个服务是否响应；AI 健康检查成功不代表模型密钥已验证。普通 HTTP 仅供可信局域网使用，不要把该端口转发到公网。

## 双 AI 战役实测

在本机网页版和两个 Azure Foundry 部署都已配置后运行：

```powershell
npm --prefix ai-teammate ci
$env:ARKHAM_BACKEND_URL = 'http://localhost:3080'
npm --prefix ai-teammate run test:dual-ai -- --difficulty Standard --docker-stats
```

每次运行创建两个独立的本地测试账号和一局可观战的《狂热者之夜》战役；账号和牌局都保留在数据库中。默认上限为 1200 次提交和 30 分钟，可分别用 `--max-steps` 和 `--max-seconds` 调整。`--difficulty Hard` 可跑困难难度。若 Compose 容器使用默认名称，`--docker-stats` 同时采样网页和数据库的 CPU、内存。日志、汇总和续跑状态保存在 Git 忽略的 `ai-teammate/data` 下；`--output-dir` 必须保持在该目录内。不要分享 `checkpoint.json`，其中包含本地测试账号凭据。

原进程确认退出后，可以用 `--resume <运行目录的绝对路径>` 接回同一局；需要保持原 System 2 模型及推理强度。如果碰到时限，可同传 `--max-seconds` 调整累计时限（最长 7200 秒，不清零已用时间）。`--max-usd` 默认 US$10；依次运行多场时，传入同一个 `--budget-file <data 直属 JSON 文件的绝对路径>`，账本最多允许五局未被替换的战役，且不允许同时运行。只有明确取消且尚未结算的试跑可用 `--retire-run <运行目录> --retire-game <游戏 ID> --budget-file <原账本>` 标记替换（最多两局，之后不可续跑，所有费用及未知请求预留均保留）。同一账本以峰值费率预留每次请求的费用，实际账单以供应商为准。`--min-remaining-usd` 可设置开新局前所需的余额。单次试跑不代表通关率。

AI 投入后不会撤回；若过检率已高且准确可知，又无提高成功率或结算效果，AI 会保留事件或支援牌。攻击与队友交战的敌人时，选项会提示未命中可能误伤队友；无线索的地点也会在调查选项上标明，仍允许为其他明确效果调查。

对比 System 2 时，可为每个进程分别设置 `SYSTEM2_PROVIDER`，并用相同的 `--seat-1 zoey-samaras-64403 --seat-2 rex-murphy-64404`。DeepSeek 官方接口使用 `DEEPSEEK_MODEL=deepseek-flash`；密钥只放在本地未跟踪的 `.env`。进程变量优先于 `.env`；同一 `.env` 有重复定义时最后一项生效。DeepSeek 思考模式至少留 4096 token 和 60 秒；官方模型截断或请求超时时，关闭思考重试一次（最多 15 秒，不重试主动取消）。汇总分别记录输入、缓存和输出 token 与超时；只算 API 实际返回的用量，峰谷费用按实际调用时间和官方费率核算。

佐伊和黛西按各自预设路线用可用 XP 换牌，升级不调用模型；签名牌和弱点不进入替换表，战役剧情牌仍由引擎保管。跑测工具用已确认的购买记录结转剩余 XP，不依赖后端的已花 XP 显示。

想试佐伊（ArkhamDB #64403）和雷克斯（#64404）时，在跑测命令后加 `--seat-1 zoey-samaras-64403 --seat-2 rex-murphy-64404`。这两套牌也可以在 AI 队友的预设选项中手动选择。[牌表来源与升级说明](ai-partner-deck-sources.md)；使用指南可在 `ai-teammate/src/data/partnerDecks.ts` 按换牌、出牌顺序、经济和弱点分别调整。

战术提示读取实时盘面和当前卡面，不按剧本名称套攻略。AI 开局会看到自己按类别整理的无序牌表；实战只使用自己牌库的剩余张数估算，不读取牌序或队友手牌。未解析的混乱符号、抽额外标记、搜索路径限制和特殊伤害规则可能让估算与实际结算不同。

检定时，投入与撤回已投入牌是不同选项；投入选项会用印刷图标和当前检定的混乱标记分布估算投入后过检率，并附牌面效果。没有引擎数据时不猜概率。若一次非必要检定需要多张牌或资源才能勉强过关，AI 应优先让擅长该属性的队友处理，或改走免检定、降难度路线。

跑测时会连接一席玩家 WebSocket，旁观者可用控制台输出的牌局 ID 打开 `/#/games/<id>/spectate`。逐步记录分别标记 L1 和 Azure Foundry L2 的 HTTP 429（包括重试成功的请求），并记录 L2 返回的缓存输入 token。

## 停止与保留数据

```powershell
docker compose --env-file .env -f docker-compose.local-ai.yml down
```

普通 `down` 保留数据库卷。不要加 `-v`，也不要删除或清理现有卷；否则可能丢失账号与牌局。
