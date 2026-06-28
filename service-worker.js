// =====================================================================
// service-worker.js
// 方針：Cache Only（オフライン優先）+ 手動更新のみ
// バージョンは ASSETS を追加・削除・変更するたびに必ず上げること
// =====================================================================
const CACHE_NAME = 'sakusaku-minesweeper-v6';

// service-worker.js 自体はキャッシュ対象に含めない。
// index.html に一本化（'./' は重複エントリになるため入れない）
const ASSET_PATHS = [
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

// 完全URL化（キャッシュキーのブレを防ぐ）
const ASSET_URLS = ASSET_PATHS.map(p => new URL(p, self.location).href);
const INDEX_URL   = new URL('./index.html', self.location).href;
const EXPECTED_COUNT = ASSET_URLS.length;

function notifyClients(payload) {
  self.clients.matchAll({ includeUncontrolled: true }).then(clients => {
    clients.forEach(client => client.postMessage(payload));
  });
}

// 1ファイルを最大3回までリトライしてキャッシュへ保存。
// 'no-store' とデフォルトのcacheモードを交互に試す（モバイル端末での不安定さ対策）。
async function cacheWithRetry(cache, url, maxRetry = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxRetry; attempt++) {
    const cacheMode = (attempt % 2 === 1) ? 'no-store' : 'default';
    try {
      const res = await fetch(url, { cache: cacheMode });
      if (!res.ok) throw new Error('HTTP ' + res.status + ' (' + cacheMode + ')');
      await cache.put(url, res);
      return { url, ok: true, attempt, cacheMode };
    } catch (err) {
      lastError = { message: String(err), attempt, cacheMode };
      if (attempt < maxRetry) {
        await new Promise(r => setTimeout(r, 300 * attempt));
      }
    }
  }
  return { url, ok: false, error: lastError };
}

// install/CACHE_NOW共通：ASSETSを個別キャッシュし、結果を通知する
async function performCaching(triggerType) {
  const cache = await caches.open(CACHE_NAME);
  const results = await Promise.allSettled(
    ASSET_URLS.map(url => cacheWithRetry(cache, url, 3))
  );

  const succeeded = [];
  const failed = [];
  results.forEach(r => {
    const v = r.value || { ok: false, url: 'unknown', error: { message: String(r.reason) } };
    if (v.ok) {
      succeeded.push(v.url);
    } else {
      failed.push({ url: v.url, error: v.error ? v.error.message : 'unknown error' });
    }
  });

  notifyClients({
    type: 'SW_INSTALL_DONE',
    trigger: triggerType, // 'install' or 'manual'
    version: CACHE_NAME,
    expected: EXPECTED_COUNT,
    succeededCount: succeeded.length,
    failedCount: failed.length,
    succeeded,
    failed
  });
}

// ---------------------------------------------------------------------
// install: 個別キャッシュ（リトライ付き・Promise.allSettled）
// skipWaiting() はここでは呼ばない（手動更新方式のため）
// ---------------------------------------------------------------------
self.addEventListener('install', event => {
  event.waitUntil(performCaching('install'));
  // ★ skipWaiting() は呼ばない。手動の「更新する」操作でのみ切替する。
});

// ---------------------------------------------------------------------
// activate: 古いキャッシュを削除 + clients.claim()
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
// fetch: Cache Only方式
//   - GET以外・http(s)以外は早期return（SWは介入しない）
//   - navigate: index.htmlのキャッシュ最優先、無ければネットワークへフォールバック
//   - その他: キャッシュにあれば返す。無ければネットワークを試すが、
//             失敗時は何も返さずconsole.warnのみ（積極フェッチはしない）
// ---------------------------------------------------------------------
self.addEventListener('fetch', event => {
  const req = event.request;

  if (req.method !== 'GET') return;
  if (!req.url.startsWith('http')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cachedIndex = await cache.match(INDEX_URL);
        if (cachedIndex) return cachedIndex;

        try {
          return await fetch(req);
        } catch (err) {
          console.warn('[SW] navigate fetch失敗・キャッシュも無し:', req.url, err);
          return new Response(
            '<h1>オフラインです</h1><p>このページはまだキャッシュされていません。一度オンラインで開いてください。</p>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;

      try {
        const netRes = await fetch(req);
        return netRes;
      } catch (err) {
        console.warn('[SW] fetch失敗・キャッシュ無し:', req.url, err);
        return new Response('', { status: 504, statusText: 'Offline and not cached' });
      }
    })()
  );
});

// ---------------------------------------------------------------------
// message: 診断要求 / 手動再キャッシュ / 手動スキップウェイティング
// ---------------------------------------------------------------------
self.addEventListener('message', event => {
  const data = event.data || {};

  if (data.type === 'GET_DIAGNOSTIC') {
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const keys = await cache.keys();
      notifyClients({
        type: 'SW_DIAGNOSTIC',
        cacheName: CACHE_NAME,
        cachedCount: keys.length,
        expectedCount: EXPECTED_COUNT,
        cachedUrls: keys.map(k => k.url)
      });
    })();
  }

  if (data.type === 'CACHE_NOW') {
    // 診断パネルの「📥 キャッシュを今すぐ手動で再取得する」ボタンから送信される。
    // install時と同じロジックで再キャッシュし、結果を通知する。
    performCaching('manual');
  }

  if (data.type === 'SKIP_WAITING') {
    // ページ側の「更新する」ボタンからのみ送信される
    self.skipWaiting();
  }
});
