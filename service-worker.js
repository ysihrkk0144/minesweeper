// =====================================================================
// service-worker.js
// バージョンは ASSETS を追加・削除・変更するたびに必ず上げること
// =====================================================================
const CACHE_NAME = 'sakusaku-minesweeper-v4';

// service-worker.js 自体はキャッシュ対象に含めない。
// パスは self.location（このSWファイルの場所）からの相対指定とし、
// 内部で new URL() により完全URLに変換してキーのブレを防ぐ。
const ASSET_PATHS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// 完全URL化（キャッシュキーを統一するため）
const ASSET_URLS = ASSET_PATHS.map(p => new URL(p, self.location).href);
const INDEX_URL   = new URL('./index.html', self.location).href;

// 接続中のクライアントへ状態を通知するヘルパー
function notifyClients(payload) {
  self.clients.matchAll({ includeUncontrolled: true }).then(clients => {
    clients.forEach(client => client.postMessage(payload));
  });
}

// ---------------------------------------------------------------------
// install: 個別キャッシュ（Promise.allSettledで1件失敗しても続行）
// ---------------------------------------------------------------------
self.addEventListener('install', event => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const results = await Promise.allSettled(
        ASSET_URLS.map(async url => {
          try {
            const res = await fetch(url, { cache: 'no-cache' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            await cache.put(url, res);
            return { url, ok: true };
          } catch (err) {
            return { url, ok: false, error: String(err) };
          }
        })
      );

      const succeeded = results.filter(r => r.value && r.value.ok).map(r => r.value.url);
      const failed = results.filter(r => !r.value || !r.value.ok)
        .map(r => (r.value ? r.value.url : 'unknown'));

      notifyClients({
        type: 'SW_INSTALL_DONE',
        version: CACHE_NAME,
        succeeded,
        failed
      });
    })()
  );
  self.skipWaiting();
});

// ---------------------------------------------------------------------
// activate: 古いバージョンのキャッシュを削除
// ---------------------------------------------------------------------
self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      );
      await self.clients.claim();
      notifyClients({ type: 'SW_ACTIVATED', version: CACHE_NAME });
    })()
  );
});

// ---------------------------------------------------------------------
// fetch:
//   - GET以外はスルー（Service Workerが介入しない）
//   - ページ遷移（navigate）は「キャッシュ最優先」、ダメならネットワーク
//   - その他の静的アセットも「キャッシュ優先 → ネットワーク → 動的キャッシュ」
// ---------------------------------------------------------------------
self.addEventListener('fetch', event => {
  const req = event.request;

  // GET以外はService Workerが触らない
  if (req.method !== 'GET') return;

  // ページ遷移（アプリ起動・リロードなど）は最優先でキャッシュ済みindex.htmlを返す
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedIndex = await cache.match(INDEX_URL);
        if (cachedIndex) return cachedIndex;

        // キャッシュに無い場合のみネットワークを試す
        try {
          const netRes = await fetch(req);
          return netRes;
        } catch (err) {
          // 完全オフラインかつキャッシュもない場合
          return new Response(
            '<h1>オフラインです</h1><p>このページはまだキャッシュされていません。一度オンラインで開いてください。</p>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      })()
    );
    return;
  }

  // 通常の静的アセット（CSS/JS/画像/manifest等）
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;

      try {
        const netRes = await fetch(req);
        if (netRes && netRes.ok && netRes.type !== 'opaque') {
          cache.put(req, netRes.clone());
        }
        return netRes;
      } catch (err) {
        // オフラインかつ未キャッシュ → 何も返せない
        return new Response('', { status: 504, statusText: 'Offline and not cached' });
      }
    })()
  );
});

// ---------------------------------------------------------------------
// クライアントからの状態問い合わせに応答（診断パネル用）
// ---------------------------------------------------------------------
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'GET_STATUS') {
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const keys = await cache.keys();
      notifyClients({
        type: 'SW_STATUS',
        version: CACHE_NAME,
        cachedUrls: keys.map(k => k.url)
      });
    })();
  }
});
