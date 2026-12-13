import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { openDatabase } from '../src/db.js';
import { createCatalogue } from '../src/catalogue.js';
import { hashPassword } from '../src/auth.js';
import { createAdminApp } from '../src/admin-app.js';

const PASSWORD = 'correct horse battery staple';
const passwordHash = hashPassword(PASSWORD);

function tempDataDir() {
  const dir = mkdtempSync(join(tmpdir(), 'seetv-admin-'));
  for (const sub of ['originals', 'videos-720p', 'thumbnails']) mkdirSync(join(dir, sub));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Starts the admin site with stand-ins for the clock, disk and conversion queue. */
async function startAdmin({ freeBytes = 500e9, seed = () => {}, progress = {} } = {}) {
  const catalogue = createCatalogue(openDatabase(':memory:'));
  seed(catalogue);
  const clock = { now: Date.parse('2026-12-12T10:00:00Z') };
  const queued = [];
  const dataDir = tempDataDir();
  const app = createAdminApp({
    catalogue, dataDir, passwordHash,
    queue: { enqueue: id => queued.push(id), get length() { return queued.length; }, progressOf: id => progress[id] ?? null, startedAt: () => null },
    freeDiskBytes: async () => freeBytes,
    now: () => clock.now,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const site = {
    origin, catalogue, clock, queued, dataDir,
    setProgress: (videoId, fraction) => { progress[videoId] = fraction; },
    get: path => fetch(origin + path, { headers: { cookie }, redirect: 'manual' }),
    post: (path, body, headers = {}) => fetch(origin + path, {
      method: 'POST', body, redirect: 'manual',
      headers: { cookie, origin, ...(body instanceof FormData ? {} : { 'content-type': 'application/x-www-form-urlencoded' }), ...headers },
    }),
    async login(password = PASSWORD) {
      const res = await site.post('/login', new URLSearchParams({ password }).toString());
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return res;
    },
  };
  return site;
}

test('pages need a login; the right password opens them with a safe session cookie', async () => {
  const site = await startAdmin({ seed: c => c.addVideo({ title: 'Converting now', status: 'converting', thumbnailFile: 'c.jpg' }) });

  const before = await site.get('/');
  assert.equal(before.status, 303);
  assert.equal(before.headers.get('location'), '/login');

  const res = await site.login();
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  const setCookie = res.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);

  const home = await site.get('/');
  assert.equal(home.status, 200);
  assert.ok((await home.text()).includes('Converting now'));
});

test('a wrong password is refused and gives no session', async () => {
  const site = await startAdmin();

  const res = await site.login('wrong');

  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
  assert.equal((await site.get('/')).status, 303);
});

test('logging out ends the session', async () => {
  const site = await startAdmin();
  await site.login();

  await site.post('/logout', '');

  assert.equal((await site.get('/')).status, 303);
});

test('after 5 wrong passwords, logins are locked for 15 minutes, even with the right one', async () => {
  const site = await startAdmin();
  for (let i = 0; i < 5; i++) assert.equal((await site.login('guess' + i)).status, 401);

  const locked = await site.login();
  assert.equal(locked.status, 429);
  assert.equal(locked.headers.get('set-cookie'), null);

  site.clock.now += 14 * 60 * 1000;
  assert.equal((await site.login()).status, 429);

  site.clock.now += 2 * 60 * 1000;
  assert.equal((await site.login()).status, 303);
});

test('forms posted from another website are refused', async () => {
  const site = await startAdmin();
  await site.login();

  const res = await site.post('/logout', '', { origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  assert.equal((await site.get('/')).status, 200, 'still logged in');

  const noOrigin = await fetch(site.origin + '/login', { method: 'POST', body: 'password=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(noOrigin.status, 403);
});

function uploadForm({ title = 'Rainbows', video = true, thumbnail = 'png' } = {}) {
  const form = new FormData();
  form.set('title', title);
  form.set('description', 'Why they curve');
  form.set('language', 'en');
  if (video) form.set('video', new Blob([Buffer.from('fake video bytes')]), 'rainbows.MOV');
  if (thumbnail === 'png') form.set('thumbnail', new Blob([Buffer.from('89504e470d0a1a0a0000', 'hex')]), 'thumb.png');
  if (thumbnail === 'exe') form.set('thumbnail', new Blob([Buffer.from('MZ fake program')]), 'thumb.png');
  return form;
}

const filesIn = (site, sub) => readdirSync(join(site.dataDir, sub));

test('uploading a video saves the original and thumbnail and queues the conversion', async () => {
  const site = await startAdmin();
  await site.login();
  assert.match(await (await site.get('/upload')).text(), /enctype="multipart\/form-data"/);

  const res = await site.post('/upload', uploadForm());

  assert.equal(res.status, 303);
  const [video] = site.catalogue.listAll();
  assert.deepEqual([video.title, video.description, video.language, video.status], ['Rainbows', 'Why they curve', 'en', 'uploaded']);
  assert.deepEqual(site.queued, [video.id]);
  assert.match(video.originalFile, /\.mov$/);
  assert.match(video.thumbnailFile, /\.png$/);
  assert.equal(readFileSync(join(site.dataDir, 'originals', video.originalFile), 'utf8'), 'fake video bytes');
  assert.deepEqual(filesIn(site, 'thumbnails'), [video.thumbnailFile]);
});

test('an upload without a thumbnail, title, or with a fake image is refused and leaves nothing behind', async () => {
  const site = await startAdmin();
  await site.login();

  for (const form of [uploadForm({ thumbnail: null }), uploadForm({ title: '  ' }), uploadForm({ thumbnail: 'exe' }), uploadForm({ video: false })]) {
    assert.equal((await site.post('/upload', form)).status, 400);
  }
  assert.deepEqual(site.catalogue.listAll(), []);
  assert.deepEqual(site.queued, []);
  assert.deepEqual(filesIn(site, 'originals'), []);
  assert.deepEqual(filesIn(site, 'thumbnails'), []);
});

test('uploads are refused when less than 20 GB of disk would remain', async () => {
  const site = await startAdmin({ freeBytes: 20e9 + 10 });
  await site.login();

  const res = await site.post('/upload', uploadForm());

  assert.equal(res.status, 507);
  assert.deepEqual(site.catalogue.listAll(), []);
  assert.deepEqual(filesIn(site, 'originals'), []);
});

test('the admin home shows free disk space', async () => {
  const site = await startAdmin({ freeBytes: 125.4e9 });
  await site.login();

  assert.match(await (await site.get('/')).text(), /125\.4 GB free/);
});

test('editing a video changes its title, description and language', async () => {
  let id;
  const site = await startAdmin({ seed: c => { id = c.addVideo({ title: 'Old & dull', status: 'ready', videoFile: 'v.mp4', thumbnailFile: 'v.jpg' }); } });
  await site.login();

  const form = await (await site.get(`/videos/${id}/edit`)).text();
  assert.ok(form.includes('value="Old &amp; dull"'));

  const res = await site.post(`/videos/${id}`, new URLSearchParams({ title: 'Bright', description: 'New words', language: 'ar' }).toString());

  assert.equal(res.status, 303);
  const v = site.catalogue.find(id);
  assert.deepEqual([v.title, v.description, v.language], ['Bright', 'New words', 'ar']);
  assert.equal((await site.get('/videos/9999/edit')).status, 404);
  assert.equal((await site.post(`/videos/${id}`, 'title=')).status, 400);
});

test('deleting a video removes it and its original, 720p and thumbnail files', async () => {
  let id;
  const site = await startAdmin({ seed: c => { id = c.addVideo({ title: 'Bye', status: 'ready', originalFile: 'o.mov', videoFile: '5.mp4', thumbnailFile: 't.jpg' }); } });
  writeFileSync(join(site.dataDir, 'originals', 'o.mov'), 'o');
  writeFileSync(join(site.dataDir, 'videos-720p', '5.mp4'), 'v');
  writeFileSync(join(site.dataDir, 'thumbnails', 't.jpg'), 't');
  await site.login();

  const res = await site.post(`/videos/${id}/delete`, '');

  assert.equal(res.status, 303);
  assert.equal(site.catalogue.find(id), null);
  for (const sub of ['originals', 'videos-720p', 'thumbnails']) assert.deepEqual(filesIn(site, sub), [], sub);
});

test('a video cannot be deleted while it is converting', async () => {
  let id;
  const site = await startAdmin({ seed: c => { id = c.addVideo({ title: 'Busy', status: 'converting', originalFile: 'b.mov', thumbnailFile: 'b.jpg' }); } });
  await site.login();

  assert.equal((await site.post(`/videos/${id}/delete`, '')).status, 409);
  assert.ok(site.catalogue.find(id));
});

test('an oversized thumbnail is refused (not hung) and leaves nothing behind', async () => {
  const site = await startAdmin();
  await site.login();
  const form = uploadForm({ thumbnail: null });
  form.set('thumbnail', new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(11 * 1024 * 1024)]), 'big.png');

  const res = await site.post('/upload', form);

  assert.equal(res.status, 413);
  assert.deepEqual(site.catalogue.listAll(), []);
  assert.deepEqual(filesIn(site, 'originals'), []);
  assert.deepEqual(filesIn(site, 'thumbnails'), []);
});

test('an unsupported video type is refused', async () => {
  const site = await startAdmin();
  await site.login();
  const form = uploadForm();
  form.set('video', new Blob([Buffer.from('MZ')]), 'setup.exe');

  assert.equal((await site.post('/upload', form)).status, 400);
  assert.deepEqual(filesIn(site, 'originals'), []);
});

test('requests addressed to an unknown host name are refused (DNS rebinding)', async () => {
  const site = await startAdmin();
  const port = new URL(site.origin).port;
  const status = await new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/login', headers: { host: `evil.example:${port}` } }, res => { res.resume(); resolve(res.statusCode); })
      .on('error', reject).end();
  });
  assert.equal(status, 421);
});

test('a malformed cookie does not break the pages', async () => {
  const site = await startAdmin();
  const res = await fetch(site.origin + '/', { headers: { cookie: 'seetv_admin=%E0%A4%A' }, redirect: 'manual' });
  assert.equal(res.status, 303);
});

test('a converting video shows a progress bar, and the list refreshes itself while work is going on', async () => {
  let id;
  const site = await startAdmin({
    seed: c => { id = c.addVideo({ title: 'Long trip', status: 'converting', originalFile: 'l.mov', thumbnailFile: 'l.jpg' }); },
    progress: {},
  });
  await site.login();
  // progress is looked up per id; set it now that the id is known
  const html = await (async () => { site.setProgress?.(id, 0.374); return (await site.get('/')).text(); })();

  assert.match(html, /<progress[^>]*value="0\.374"[^>]*max="1"/);
  assert.ok(html.includes('37%'));
  assert.match(html, /<meta http-equiv="refresh" content="\d+">/);
});

test('the list does not refresh itself when nothing is converting', async () => {
  const site = await startAdmin({ seed: c => c.addVideo({ title: 'Done', status: 'ready', videoFile: 'd.mp4', thumbnailFile: 'd.jpg' }) });
  await site.login();

  assert.doesNotMatch(await (await site.get('/')).text(), /http-equiv="refresh"/);
});
