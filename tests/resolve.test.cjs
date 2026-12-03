// Offline tests for the two-stage flow. Network-layer tests come from
// TeamBreakerr/gopeed-extension-pikpak PR #1 (learnr-reader), adapted to v1.1 (login + save-to-drive).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../index.js'), 'utf8');

function runtime(responses = [], settings = {}, storage = {}) {
  const calls = [], logs = [], delays = [];
  let resolve, start, done, error;
  class MessageError extends Error {}
  class XHR {
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    getResponseHeader(name) {
      if (name === 'Retry-After') return this.reply.retryAfter || null;
      return (this.reply.headers && this.reply.headers[name]) || null;
    }
    send(body) {
      calls.push({ method: this.method, url: this.url, timeout: this.timeout, body });
      const reply = responses.shift();
      assert.ok(reply, 'unexpected extra request ' + this.method + ' ' + this.url);
      if (reply.event) return this[reply.event]();
      this.reply = reply;
      this.status = reply.status || 200;
      this.responseText = JSON.stringify(reply.body || {});
      this.onload();
    }
  }
  const context = vm.createContext({
    XMLHttpRequest: XHR, MessageError,
    setTimeout(fn, ms) { delays.push(ms); fn(); },
    gopeed: {
      settings,
      events: { onResolve(fn) { resolve = fn; }, onStart(fn) { start = fn; }, onError(fn) { error = fn; }, onDone(fn) { done = fn; } },
      storage: { get: k => (k in storage ? storage[k] : null), set: (k, v) => { storage[k] = String(v); } },
      logger: Object.fromEntries(['debug', 'info', 'warn', 'error'].map(k => [k, (...a) => logs.push(a.join(' '))])),
    },
  });
  vm.runInContext(source, context);
  return { context, calls, logs, delays, resolve, start, error, done, MessageError, storage };
}

const PENDING = 'https://pikpak-pending.invalid/file';
const labels = (id, ancestors = '') => ({
  'pikpak-share-file': '1', 'pikpak-share-id': 'test', 'pikpak-file-id': id, 'pikpak-ancestors': ancestors, 'pikpak-size': '1000',
});
function loggedInStorage() {
  return { device_id: 'dev', account: 'u', access_token: 'tok', refresh_token: 'rt', user_id: 'uid',
    expires_at: String(Date.now() + 3600e3) };
}

function errorTask(url, initialLabels = labels('a')) {
  let continues = 0;
  const req = {
    url,
    labels: Object.assign({}, initialLabels),
    setUrl(next) { this.url = next; },
    putLabel(key, value) { this.labels[key] = value; },
  };
  const task = {
    meta: { req },
    continue() { continues++; },
  };
  return { ctx: { task }, req, get continues() { return continues; } };
}

test('network and timeout failures recover with backoff and finite request timeout', async () => {
  const r = runtime([{ event: 'onerror' }, { event: 'ontimeout' }, { body: { ok: true } }]);
  const result = await r.context.httpJson({ url: 'https://api.example/detail?pass_code=SECRET' });
  assert.equal(result.data.ok, true);
  assert.deepEqual(r.delays, [1000, 2000]);
  assert.ok(r.calls.every(c => c.timeout === 30000));
  assert.ok(!r.logs.join('').includes('SECRET'));
});

test('retry limit is enforced without leaking query secrets', async () => {
  const r = runtime(Array.from({ length: 5 }, () => ({ event: 'onerror' })));
  await assert.rejects(r.context.httpJson({ url: 'https://api.example/detail?token=SECRET' }),
    e => /failed after 5 attempts/.test(e.message) && !e.message.includes('SECRET'));
  assert.equal(r.calls.length, 5);
});

test('retryable HTTP statuses recover and respect Retry-After', async () => {
  const r = runtime([{ status: 503 }, { status: 429, retryAfter: '3' }, { body: { ok: true } }]);
  assert.equal((await r.context.httpJson({ url: 'https://api.example' })).data.ok, true);
  assert.deepEqual(r.delays, [1000, 3000]);
});

function listingReplies() {
  return [
    { body: { captcha_token: 'c' } },
    { body: { share_status: 'OK', files: [
      { id: 'a', name: 'a.mp4', size: '10' }, { id: 'b', name: 'b.zip', size: '20' },
      { id: 'f', name: 'sub', kind: 'drive#folder' },
    ] } },
    { body: { share_status: 'OK', files: [{ id: 'c', name: 'c.zip', size: '30' }] } },
  ];
}

test('resolve lists every file with sizes and no per-file link requests', async () => {
  const r = runtime(listingReplies());
  const ctx = { req: { url: 'https://mypikpak.com/s/test' } };
  await r.resolve(ctx);
  assert.equal(ctx.res.files.length, 3);
  assert.equal(ctx.res.files[2].path, 'sub');
  assert.equal(ctx.res.files[2].size, 30);
  assert.equal(ctx.res.files[2].req.labels['pikpak-ancestors'], 'f');
  assert.equal(ctx.res.files[0].req.labels['pikpak-size'], '10');
  assert.ok(ctx.res.files.every(f => /^https:\/\/pikpak-pending\.invalid\/file\?id=[a-f0-9]{32}$/i.test(f.req.url)));
  assert.ok(ctx.res.files.every(f => f.req.labels["pikpak-pending-id"]));
  assert.ok(Object.keys(r.storage).some(k => k.indexOf("pending_task:") === 0));
  assert.equal(r.calls.length, 3);
  assert.ok(!r.calls.some(c => /file_info|restore/.test(c.url)));
});


test('Android fallback restores task metadata from opaque pending URL without exposing share tokens', async () => {
  const storage = {};
  const r = runtime(listingReplies(), {}, storage);
  const ctx = { req: { url: 'https://mypikpak.com/s/test' } };
  await r.resolve(ctx);
  const task = ctx.res.files[0].req;
  const id = /[?&]id=([a-f0-9]{32})/i.exec(task.url)[1];
  const meta = JSON.parse(storage['pending_task:' + id]);
  assert.equal(meta.shareId, 'test');
  assert.equal(meta.fileId, 'a');
  assert.ok(!task.url.includes('pass'));
  assert.ok(!task.url.includes(meta.shareId + '&'));
  // Simulate Gopeed 2.0's request wrapper: mutations must go through its methods.
  const req = {
    url: task.url,
    labels: {},
    extra: { header: {} },
    setUrl(url) { this.url = url; },
    putLabel(key, value) { this.labels[key] = value; },
    putHeader(key, value) { this.extra.header[key] = value; },
  };
  const start = runtime([
    { body: { captcha_token: 'c' } },
    { body: { file_info: { web_content_link: 'https://download.example/android-fallback' } } },
  ], {}, storage);
  await start.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/android-fallback');
  assert.equal(req.labels["pikpak-share-file"], "1");
  assert.equal(req.labels["pikpak-share-id"], "test");
  assert.equal(req.labels["pikpak-file-id"], "a");
});

test('bounded mapPool preserves input order and returns every result', async () => {
  const r = runtime([]);
  const values = await r.context.mapPool([3, 1, 2], 2, value => Promise.resolve(value * 2));
  assert.deepEqual(Array.from(values), [6, 2, 4]);
});

test('listing failure is a visible error, not a fallback download', async () => {
  const r = runtime(Array.from({ length: 5 }, () => ({ event: 'onerror' })));
  const ctx = { req: { url: 'https://mypikpak.com/s/test' } };
  await assert.rejects(r.resolve(ctx), e => e instanceof r.MessageError);
  assert.equal(ctx.res, undefined);
});

test('start gets a link for the selected video only and keeps task options', async () => {
  const r = runtime([{ body: { captcha_token: 'c' } },
    { body: { file_info: { web_content_link: 'https://download.example/a' } } }]);
  const req = { url: PENDING, labels: labels('a'), extra: { header: { 'X-Test': 'keep' } } };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/a');
  assert.equal(req.extra.header['X-Test'], 'keep');
  assert.ok(r.calls[1].url.includes('file_id=a'));
});

test('anonymous non-video file fails closed with a login hint', async () => {
  const r = runtime([{ body: { captcha_token: 'c' } }, { body: { file_info: {} } }]);
  const req = { url: 'https://download.example/expired', labels: labels('b') };
  await assert.rejects(r.start({ task: { meta: { req } } }), /账号密码/);
  assert.equal(req.url, PENDING);
});

test('logged in: start saves only the selected file to the drive', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: {} } },
    { body: { captcha_token: 'captcha-restore' } },
    { body: { restore_status: 'RESTORE_COMPLETE', params: { trace_file_ids: '{"c":"own-c"}' } } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/own-c' } },
  ], { username: 'u', password: 'p' }, loggedInStorage());
  const req = { url: PENDING, labels: labels('c', 'f') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/own-c');
  const restore = r.calls.find(c => c.url.includes('/share/restore'));
  const body = JSON.parse(restore.body);
  assert.deepEqual(body.file_ids, ['c']);
  assert.deepEqual(body.ancestor_ids, ['f']);
  assert.equal(r.storage['restored:test:c'], 'own-c');
});

test('logged in: a file saved before is reused, not saved again', async () => {
  const st = Object.assign(loggedInStorage(), { 'restored:test:c': 'own-c' });
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: {} } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/own-c2' } },
  ], { username: 'u', password: 'p' }, st);
  const req = { url: PENDING, labels: labels('c', 'f') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/own-c2');
  assert.ok(!r.calls.some(c => c.url.includes('/share/restore')));
});


test('Gopeed 2.0: expired PikPak URL is refreshed once and task continues', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: { web_content_link: 'https://download.example/refreshed' } } },
  ], { username: 'u', password: 'p' }, loggedInStorage());
  const t = errorTask('https://download.example/expired');
  t.ctx.error = new Error('HTTP 403 Forbidden');
  await r.error(t.ctx);
  assert.equal(t.req.url, 'https://download.example/refreshed');
  assert.equal(t.req.labels['pikpak-url-refresh-attempted'], '1');
  assert.equal(t.continues, 1);
  assert.equal(r.calls.length, 2);
});

test('Gopeed 2.0: Content-Range failures are not treated as expired URLs', async () => {
  const r = runtime([]);
  const t = errorTask('https://download.example/current');
  t.ctx.error = new Error('invalid HTTP range response: Content-Range does not match requested range');
  await r.error(t.ctx);
  assert.equal(t.req.url, 'https://download.example/current');
  assert.equal(t.continues, 0);
  assert.equal(r.calls.length, 0);
});

test('Gopeed 2.0: quota-related 403 errors are not retried with a new URL', async () => {
  const r = runtime([]);
  const t = errorTask('https://download.example/current');
  t.ctx.error = new Error('HTTP 403: daily traffic quota exceeded');
  await r.error(t.ctx);
  assert.equal(t.req.url, 'https://download.example/current');
  assert.equal(t.continues, 0);
  assert.equal(r.calls.length, 0);
});

test('Gopeed 2.0: a task URL is refreshed at most once', async () => {
  const r = runtime([]);
  const t = errorTask('https://download.example/current', Object.assign(labels('a'), {
    'pikpak-url-refresh-attempted': '1',
  }));
  t.ctx.error = new Error('HTTP 403 Forbidden');
  await r.error(t.ctx);
  assert.equal(t.req.url, 'https://download.example/current');
  assert.equal(t.continues, 0);
  assert.equal(r.calls.length, 0);
});

test('other tasks are left alone', async () => {
  const r = runtime([]);
  const req = { url: 'https://example.com/x', labels: {} };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://example.com/x');
});


test('PR #4: files already owned by this account are downloaded without restoring again', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-share-info' } },
    { body: { file_info: {} } },
    { body: { captcha_token: 'captcha-restore' } },
    { body: { error_code: 400, error_description: "You don't need to restore your own files or folders" } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/already-owned' } },
  ], { username: 'u', password: 'p' }, loggedInStorage());
  const req = { url: PENDING, labels: labels('source-file', 'folder') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/already-owned');
  assert.ok(r.calls.some(c => c.url.includes('/drive/v1/files/source-file')));
  assert.ok(!r.calls.some(c => c.url.includes('/drive/v1/share/restore') && c.url.includes('file_ids=source-file')));
});

test('PR #4: CAPTCHA token is refreshed when the API action changes', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-share-info' } },
    { body: { file_info: {} } },
    { body: { captcha_token: 'captcha-restore' } },
    { body: { error_code: 400, error_description: "You don't need to restore your own files or folders" } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/already-owned' } },
  ], { username: 'u', password: 'p' }, loggedInStorage());
  const req = { url: PENDING, labels: labels('source-file', 'folder') };
  await r.start({ task: { meta: { req } } });
  const captchaActions = r.calls.filter(c => c.url.includes('/captcha/init')).map(c => JSON.parse(c.body).action);
  assert.deepEqual(captchaActions, [
    'GET:/drive/v1/share/file_info',
    'POST:/drive/v1/share/restore',
    'GET:/drive/v1/files/source-file',
  ]);
  const ownFileCall = r.calls.find(c => c.url.includes('/drive/v1/files/source-file'));
  assert.ok(!ownFileCall.url.includes('_magic='));
  assert.ok(!ownFileCall.url.includes('usage=FETCH'));
});


test('anonymous full-length video stream passes the Range size check', async () => {
  const r = runtime([
    { body: { captcha_token: 'c' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/full' } }] } } },
    { status: 206, headers: { 'Content-Range': 'bytes 0-0/1000' } },
  ]);
  const req = { url: PENDING, labels: labels('video') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://stream.example/full');
});

test('anonymous shortened preview stream is rejected with a clear message', async () => {
  const r = runtime([
    { body: { captcha_token: 'c' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/preview' } }] } } },
    { status: 206, headers: { 'Content-Range': 'bytes 0-0/600' } },
  ]);
  const req = { url: PENDING, labels: labels('video') };
  await assert.rejects(r.start({ task: { meta: { req } } }), /预览片段/);
  assert.equal(req.url, PENDING);
});

test('Range unsupported by CDN does not block an otherwise valid video link', async () => {
  const r = runtime([
    { body: { captcha_token: 'c' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/video' } }] } } },
    { status: 200, headers: {} },
  ]);
  const req = { url: PENDING, labels: labels('video') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://stream.example/video');
});

test('cleanup defaults to keep; trash and permanent delete only target extension-saved copies', async () => {
  const key = 'restored:test:file';
  const keepStorage = Object.assign(loggedInStorage(), { [key]: 'extension-owned-copy' });
  const keep = runtime([], {}, keepStorage);
  await keep.done({ task: { meta: { req: { labels: labels('file') } } } });
  assert.equal(keep.calls.length, 0);
  assert.equal(keep.storage[key], 'extension-owned-copy');

  const trashStorage = Object.assign(loggedInStorage(), { [key]: 'extension-owned-copy' });
  const trash = runtime([
    { body: { captcha_token: 'captcha-trash' } },
    { body: {} },
  ], { username: 'u', password: 'p', cleanup_after_download: 'trash' }, trashStorage);
  await trash.done({ task: { meta: { req: { labels: labels('file') } } } });
  assert.ok(trash.calls.some(c => c.url.includes('/drive/v1/files:batchTrash')));
  assert.ok(!trash.calls.some(c => c.url.includes('/drive/v1/files:batchDelete')));
  assert.equal(trash.storage[key], '');

  const permanentStorage = Object.assign(loggedInStorage(), { [key]: 'extension-owned-copy' });
  const permanent = runtime([
    { body: { captcha_token: 'captcha-delete' } },
    { body: {} },
  ], { username: 'u', password: 'p', cleanup_after_download: 'delete' }, permanentStorage);
  await permanent.done({ task: { meta: { req: { labels: labels('file') } } } });
  const deleteCall = permanent.calls.find(c => c.url.includes('/drive/v1/files:batchDelete'));
  assert.ok(deleteCall, 'permanent-delete mode calls PikPak batchDelete');
  assert.deepEqual(JSON.parse(deleteCall.body).ids, ['extension-owned-copy']);
  assert.ok(!permanent.calls.some(c => c.url.includes('/drive/v1/files:batchTrash')));
  assert.equal(permanent.storage[key], '');

  // 分享直链/账号原有文件没有扩展转存缓存，不允许触发删除 API。
  const untracked = runtime([], { username: 'u', password: 'p', cleanup_after_download: 'delete' }, loggedInStorage());
  await untracked.done({ task: { meta: { req: { labels: labels('not-restored') } } } });
  assert.equal(untracked.calls.length, 0);
});


test('logged-in preview stream is replaced with the restored full-size file', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/preview' } }] } } },
    { status: 206, headers: { 'Content-Range': 'bytes 0-0/600' } },
    { body: { captcha_token: 'captcha-restore' } },
    { body: { restore_status: 'RESTORE_COMPLETE', params: { trace_file_ids: '{"video":"own-video"}' } } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/full-video' } },
  ], { username: 'u', password: 'p' }, loggedInStorage());
  const req = { url: PENDING, labels: labels('video') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/full-video');
  const restore = r.calls.find(c => c.url.includes('/drive/v1/share/restore'));
  assert.deepEqual(JSON.parse(restore.body).file_ids, ['video']);
});


test('disable media link: anonymous share never falls back to a media stream', async () => {
  const r = runtime([
    { body: { captcha_token: 'c' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/media' } }] } } },
  ], { disable_media_link: '1' });
  const req = { url: PENDING, labels: labels('video') };
  await assert.rejects(r.start({ task: { meta: { req } } }), /禁用媒体链接.*原始下载直链/);
  assert.equal(req.url, PENDING);
});

test('disable media link: logged-in share restores and requests the original FETCH URL', async () => {
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/media' } }] } } },
    { body: { captcha_token: 'captcha-restore' } },
    { body: { restore_status: 'RESTORE_COMPLETE', params: { trace_file_ids: '{"video":"own-video"}' } } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/original' } },
  ], { username: 'u', password: 'p', disable_media_link: '1', use_transcoding: '1' }, loggedInStorage());
  const req = { url: PENDING, labels: labels('video') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/original');
  const ownFileCall = r.calls.find(c => c.url.includes('/drive/v1/files/own-video'));
  assert.ok(ownFileCall.url.includes('usage=FETCH'));
  assert.ok(!req.url.includes('stream.example'));
});

test('disable media link: cached restored files also use FETCH and ignore media URLs', async () => {
  const st = Object.assign(loggedInStorage(), { 'restored:test:video': 'own-video' });
  const r = runtime([
    { body: { captcha_token: 'captcha-file-info' } },
    { body: { file_info: { medias: [{ link: { url: 'https://stream.example/media' } }] } } },
    { body: { captcha_token: 'captcha-own-file' } },
    { body: { web_content_link: 'https://download.example/cached-original' } },
  ], { username: 'u', password: 'p', disable_media_link: '1' }, st);
  const req = { url: PENDING, labels: labels('video') };
  await r.start({ task: { meta: { req } } });
  assert.equal(req.url, 'https://download.example/cached-original');
  assert.ok(r.calls.some(c => c.url.includes('/drive/v1/files/own-video?usage=FETCH')));
});
