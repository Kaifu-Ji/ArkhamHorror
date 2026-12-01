const scope = new URL(self.registration.scope)
const shell = scope.href
const assetsPath = new URL('assets/', scope).pathname
const cachePrefix = `arkham-touch-shell:${scope.pathname}:`
const CACHE = `${cachePrefix}v2`

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    const response = await fetch(shell, { cache: 'reload' })
    if (!response.ok) throw new Error('Shell unavailable')
    const html = await response.clone().text()
    const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
      .map((match) => new URL(match[1], scope))
      .filter((url) => url.origin === scope.origin && url.pathname.startsWith(assetsPath))
      .map((url) => url.href)
    const icons = ['manifest.webmanifest', 'seal.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png']
      .map((file) => new URL(file, scope).href)
    await cache.addAll([...icons, ...new Set(assets)])
    await cache.put(shell, response)
  }))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key !== CACHE && (
      key.startsWith(cachePrefix) || (scope.pathname === '/' && key === 'arkham-touch-shell-v1')
    ))
    .map((key) => caches.delete(key)))))
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return
  if (event.request.mode === 'navigate' && url.pathname === scope.pathname) {
    event.respondWith(fetch(event.request).catch(async () => (await cached(shell)) ?? Response.error()))
  } else if (url.pathname.startsWith(assetsPath)) {
    event.respondWith(cached(event.request).then((hit) => hit ?? fetch(event.request)))
  }
})

async function cached(request) {
  return (await caches.open(CACHE)).match(request)
}
