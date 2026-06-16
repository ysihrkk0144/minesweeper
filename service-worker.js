// バージョンはASSETSを変更するたびに必ず上げること
const CACHE_NAME = 'sakusaku-minesweeper-v3';

// service-worker.js 自体はリストに含めない
const ASSETS = [
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// ---- install: 個別キャッシュ（1ファイル失敗で全滅しない） ----
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.allSettled(
        ASSETS.map(url =>
          cache.add(url).catch(err => {
            console.warn('[SW] キャッシュ失敗:', url, err);
          })
        )
      )
    ).then(() => {
      // キャッシュ完了をクライアントへ通知
      self.clients.matchAll({ includeUncontrolled: true }).then(clients => {
        clients.forEach(client =>
          client.postMessage({ type: 'CACHE_READY', version: CACHE_NAME })
        );
      });
    })
  );
  self.skipWaiting();
});

// ---- activate: 古いキャッシュを削除 ----
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

// ---- fetch: GETのみ処理、それ以外はスルー ----
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return; // GET以外はスルー

  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      // キャッシュになければネットワークから取得し、動的にキャッシュ保存
      return fetch(event.request).then(response => {
        if (response && response.status === 200 && response.type !== 'opaque') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => {
        // オフラインかつキャッシュなし → index.htmlにフォールバック
        return caches.match('./index.html');
      });
    })
  );
});
