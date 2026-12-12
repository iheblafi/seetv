import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { join } from 'node:path';
import { openDatabase } from '../src/db.js';
import { createCatalogue } from '../src/catalogue.js';
import { createPublicApp } from '../src/public-app.js';

const dataDir = mkdtempSync(join(tmpdir(), 'seetv-test-'));
mkdirSync(join(dataDir, 'videos-720p'));
mkdirSync(join(dataDir, 'thumbnails'));
after(() => rmSync(dataDir, { recursive: true, force: true }));

/** Starts the public site on a free port with a fresh catalogue. */
async function startSite(seed = () => {}) {
  const catalogue = createCatalogue(openDatabase(':memory:'));
  seed(catalogue);
  const server = createPublicApp({ catalogue, dataDir }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const port = server.address().port;
  return {
    get: (path, init) => fetch(base + path, init),
    /** Sends the path exactly as written (fetch would clean up "..") */
    rawGet: path => new Promise((resolve, reject) => {
      request({ host: '127.0.0.1', port, path }, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject).end();
    }),
  };
}

test('home page lists ready videos with links to their watch pages', async () => {
  let readyId;
  const site = await startSite(c => {
    readyId = c.addVideo({ title: 'How rain forms', status: 'ready', videoFile: 'a.mp4', thumbnailFile: 'a.jpg' });
    c.addVideo({ title: 'Not finished yet', status: 'converting', thumbnailFile: 'b.jpg' });
  });

  const res = await site.get('/');
  const html = await res.text();

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.ok(html.includes('How rain forms'));
  assert.ok(html.includes(`href="/watch/${readyId}"`));
  assert.ok(!html.includes('Not finished yet'));
});

test('video titles cannot inject HTML into the page', async () => {
  const site = await startSite(c => {
    c.addVideo({ title: '<script>alert(1)</script>', status: 'ready', videoFile: 'x.mp4', thumbnailFile: 'x.jpg' });
  });

  const html = await (await site.get('/')).text();

  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('watch page shows the player, title and description of a ready video', async () => {
  let id;
  const site = await startSite(c => {
    id = c.addVideo({ title: 'Clouds', description: 'Why clouds float', status: 'ready', videoFile: 'c.mp4', thumbnailFile: 'c.jpg' });
  });

  const res = await site.get(`/watch/${id}`);
  const html = await res.text();

  assert.equal(res.status, 200);
  assert.ok(html.includes('Clouds'));
  assert.ok(html.includes('Why clouds float'));
  assert.match(html, new RegExp(`<video[^>]*src="/media/videos/${id}\\?`));
});

test('watch page is 404 for videos that are not ready, missing, or badly addressed', async () => {
  let busyId;
  const site = await startSite(c => {
    busyId = c.addVideo({ title: 'Busy', status: 'converting', thumbnailFile: 'b.jpg' });
  });

  for (const path of [`/watch/${busyId}`, '/watch/9999', '/watch/abc', '/watch/1.5']) {
    assert.equal((await site.get(path)).status, 404, path);
  }
});

test('video file supports seeking with byte ranges', async () => {
  writeFileSync(join(dataDir, 'videos-720p', 'seek.mp4'), '0123456789');
  let id;
  const site = await startSite(c => {
    id = c.addVideo({ title: 'Seek', status: 'ready', videoFile: 'seek.mp4', thumbnailFile: 's.jpg' });
  });

  const whole = await site.get(`/media/videos/${id}`);
  assert.equal(whole.status, 200);
  assert.match(whole.headers.get('content-type'), /video\/mp4/);
  assert.equal(whole.headers.get('accept-ranges'), 'bytes');
  assert.equal(await whole.text(), '0123456789');

  const part = await site.get(`/media/videos/${id}`, { headers: { Range: 'bytes=3-6' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 3-6/10');
  assert.equal(await part.text(), '3456');
});

test('thumbnail is served for a ready video', async () => {
  writeFileSync(join(dataDir, 'thumbnails', 'thumb.jpg'), 'jpegbytes');
  let id;
  const site = await startSite(c => {
    id = c.addVideo({ title: 'T', status: 'ready', videoFile: 't.mp4', thumbnailFile: 'thumb.jpg' });
  });

  const res = await site.get(`/media/thumbnails/${id}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /image\/jpeg/);
  assert.equal(await res.text(), 'jpegbytes');
});

test('media is never served for unready videos or outside the media folders', async () => {
  writeFileSync(join(dataDir, 'busy.mp4'), 'busy');
  writeFileSync(join(dataDir, 'secret.txt'), 'secret');
  let busyId, sneakyId;
  const site = await startSite(c => {
    busyId = c.addVideo({ title: 'Busy', status: 'converting', videoFile: 'busy.mp4', thumbnailFile: 'b.jpg' });
    sneakyId = c.addVideo({ title: 'Sneaky', status: 'ready', videoFile: '../secret.txt', thumbnailFile: '../secret.txt' });
  });

  for (const path of [`/media/videos/${busyId}`, `/media/videos/${sneakyId}`, `/media/thumbnails/${sneakyId}`,
    '/media/videos/../../secret.txt', '/media/videos/..%2F..%2Fsecret.txt', '/static/..%2F..%2Fsecret.txt']) {
    const res = await site.rawGet(path);
    assert.notEqual(res.status, 200, path);
    assert.ok(!res.body.includes('secret'), path);
  }
});

test('a server error shows a plain error page, never internal details', async () => {
  const site = await startSite();
  const broken = { listReady() { throw new Error('database is locked at C:\\seetv-data\\seetv.db'); }, findReady: () => null };
  const server = createPublicApp({ catalogue: broken, dataDir }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  after(() => server.close());

  const res = await fetch(`http://127.0.0.1:${server.address().port}/`);
  const body = await res.text();

  assert.equal(res.status, 500);
  assert.ok(!body.includes('database is locked'));
  assert.ok(!body.includes('seetv.db'));
  assert.ok(!body.includes('at '), 'no stack trace');
});

test('pages carry basic security headers', async () => {
  const site = await startSite();
  const res = await site.get('/');

  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'same-origin');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('the public site has no admin pages', async () => {
  const site = await startSite();
  for (const path of ['/login', '/upload', '/videos/1/edit']) {
    assert.equal((await site.get(path)).status, 404, path);
  }
  assert.equal((await site.get('/upload', { method: 'POST', body: 'x' })).status, 404);
});

test('media URLs change when the file behind them changes, so browsers never show a stale copy', async () => {
  let id;
  const site = await startSite(c => { id = c.addVideo({ title: 'V', status: 'ready', videoFile: '1-abc.mp4', thumbnailFile: 'th1.jpg' }); });

  const watch = await (await site.get(`/watch/${id}`)).text();
  const home = await (await site.get('/')).text();

  assert.ok(watch.includes(`src="/media/videos/${id}?v=1-abc.mp4"`));
  assert.ok(home.includes(`src="/media/thumbnails/${id}?v=th1.jpg"`));
});
