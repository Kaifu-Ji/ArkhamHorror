# 诡镇奇谈 · 调查桌

独立的 Vue 3 / TypeScript 触屏客户端。适用于 iPad 横竖屏和 iPhone 竖屏，仍使用原版牌局与规则引擎。旧前端、后端和本地卡图包不需要修改。

要与桌面版及 AI 队友一起使用，请按[本地部署指南](../docs/local-ai-ipad-guide.md)启动统一服务，从 `/touch/` 打开调查桌。以下说明用于独立开发。

```powershell
cd frontend-touch
npm ci
npm run dev
```

服务器默认监听 `0.0.0.0:3031`。同一 Wi-Fi 下可在 Safari 打开 `http://<电脑局域网地址>:3031`，再通过分享菜单选择「添加到主屏幕」。生产构建可用 `npm run build`，再运行 `npm run preview`；请在本应用目录内运行，保留并列的 `frontend` 目录供中文规则和剧情读取。生产版在 HTTPS 或 localhost 下缓存应用外壳；普通局域网 HTTP 不支持 Service Worker，牌局本身始终需要网络和后端。普通 HTTP 仅用于可信任的局域网，不适合公开承载登录。

| 配置 | 默认值与用途 |
|---|---|
| `ARKHAM_BACKEND_URL` | `http://localhost:3030`，代理 `/api`（含 WebSocket）。 |
| `AI_TEAMMATE_URL` | `http://localhost:3100`，代理 `/ai-api`（含实时状态流）。如需使用 AI 队友，同时将 `ARKHAM_BACKEND_URL` 指向同一套规则服务器，例如 `http://localhost:3080`。 |
| `LOCAL_ZH_CARDS_DIR` | 如存在，读取本机 ArkhamHorrorLocal Windows 中文包的 `cards` 目录。设置为空串禁用本地图；缺图依次尝试中文 CDN、英文 CDN。卡包不会被复制或写入。 |
| `VITE_LEGACY_URL` | 默认是同主机的 `:3030`（本地原版网页）。代理其他规则服务器时，设置为对应原版网页的地址。 |

地图上的金色按钮直接移动、调查或攻击；点卡面只看详情。底部固定显示装备、威胁区、手牌和牌堆。手牌可横向滑动，轻点看原图，长按查看可执行操作。可操作的牌向上拖到桌面，只有一个选项时直接执行，有多个时在落点附近展开；松手在桌面之外不会提交。点右上角的 AI 调查员头像可打开队友面板。检定从地图上方结算，按「全部选项」可以展开完整决定列表。

支持逐步选项、剧情、战役继续、常规数量分配、补给分配和选牌组；专用战役／场景设置、命运选择、交换数量等仍需在原版网页处理。检定预计成功率仅在引擎提供完整、单次抽取的数值时显示。六套预置牌组可在大厅导入，也可在牌局选牌时直接使用。

运行 `npm run tc`、`npm test`、`npm run build`。部署到统一服务的 `/touch/` 时，用 `npm run build -- --base /touch/`。
