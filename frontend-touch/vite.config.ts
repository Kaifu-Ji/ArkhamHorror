import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env }
  const root = import.meta.dirname
  const legacy = resolve(root, '..', 'frontend')
  const local = env.LOCAL_ZH_CARDS_DIR ?? String.raw`E:\Download\Arkham\ArkhamHorrorLocal-Windows-v20260807\ArkhamHorrorLocal-Windows-v20260807\cards`
  const catalog = resolve(legacy, 'public', 'cards_zh-cn.json')
  const locale = resolve(legacy, 'src', 'locales', 'zh-cn')
  const localeFiles = readdirSync(locale, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replace(/\\/g, '/')).filter((file) => file.endsWith('.json')).sort()
  const localeIndex = JSON.stringify(localeFiles)

  function localAssets(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const url = (req.url ?? '').split('?')[0]
    const card = /^\/local-zh-cards\/([0-9a-z_-]+\.avif)$/.exec(url)
    const passage = /^\/touch-locale\/((?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.json)$/.exec(url)
    if (!card && !passage && url !== '/touch-cards.json' && url !== '/touch-locale-index.json') return next()
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    if (url === '/touch-locale-index.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' })
      res.end(req.method === 'HEAD' ? undefined : localeIndex)
      return
    }
    const file = card ? (local && resolve(local, card[1])) : passage ? resolve(locale, passage[1]) : catalog
    try {
      if (!file) return void res.writeHead(404).end()
      const stat = statSync(file, { throwIfNoEntry: false })
      if (!stat?.isFile()) return void res.writeHead(404).end()
      res.writeHead(200, {
        'Content-Type': card ? 'image/avif' : 'application/json; charset=utf-8',
        'Content-Length': stat.size,
        'Cache-Control': card ? 'public, max-age=86400' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      })
      if (req.method === 'HEAD') return void res.end()
      createReadStream(file).on('error', (error) => {
        console.error('Touch asset read failed', error)
        res.destroy()
      }).pipe(res)
    } catch (error) {
      console.error('Touch asset unavailable', error)
      res.writeHead(500).end()
    }
  }

  const network = {
    host: '0.0.0.0',
    port: 3031,
    strictPort: true,
    proxy: {
      '/api': { target: env.ARKHAM_BACKEND_URL ?? 'http://localhost:3030', ws: true, changeOrigin: true },
      '/ai-api': { target: env.AI_TEAMMATE_URL ?? 'http://localhost:3100', changeOrigin: true, rewrite: (path: string) => path.replace(/^\/ai-api(?=\/|$)/, '') },
    },
  }
  return {
    plugins: [vue(), {
      name: 'touch-local-assets',
      configureServer(server) { server.middlewares.use(localAssets) },
      configurePreviewServer(server) { server.middlewares.use(localAssets) },
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'touch-cards.json', source: readFileSync(catalog) })
        this.emitFile({ type: 'asset', fileName: 'touch-locale-index.json', source: localeIndex })
        for (const file of localeFiles) {
          this.emitFile({ type: 'asset', fileName: `touch-locale/${file}`, source: readFileSync(resolve(locale, file)) })
        }
      },
    }],
    server: { ...network, fs: { allow: [root, legacy] } },
    preview: network,
  }
})
