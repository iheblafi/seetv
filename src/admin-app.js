import express from 'express';
import { createSessions, verifyPassword } from './auth.js';
import { escapeHtml, page } from './html.js';
import { VideoStatus } from './catalogue.js';
import { SECURITY_HEADERS } from './public-app.js';
import { mediaDirs } from './config.js';
import { formatBytes, receiveUpload, UploadError, VIDEO_EXTENSIONS } from './upload.js';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';

const COOKIE = 'seetv_admin';
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
const KEEP_FREE_BYTES = 20e9;
const MAX_VIDEO_BYTES = 20e9;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 5000;
const LANGUAGES = { en: 'English', ar: 'العربية (Arabic)' };

/**
 * The admin website (upload, edit, delete). It must only ever listen on
 * 127.0.0.1 and be reached from this PC or privately over Tailscale.
 */
export function createAdminApp({
  catalogue, dataDir, passwordHash, queue, freeDiskBytes, now = Date.now,
  staticDir = join(import.meta.dirname, '..', 'public'),
  allowedHostnames = ['127.0.0.1', 'localhost'],
}) {
  const sessions = createSessions({ now });
  const { originalsDir, videosDir, thumbnailsDir } = mediaDirs(dataDir);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set(SECURITY_HEADERS); res.set('Cache-Control', 'no-store'); next(); });
  // Only answer to known host names, so a hostile site cannot reach this server through DNS rebinding.
  app.use((req, res, next) => {
    const hostname = hostnameOf(req.headers.host);
    if (hostname && allowedHostnames.includes(hostname)) return next();
    res.status(421).type('text').send('Unknown host name.');
  });
  app.use('/static', express.static(staticDir, { maxAge: '1h', dotfiles: 'deny', index: false }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));

  const sessionToken = req => parseCookies(req.headers.cookie)[COOKIE];
  const lockout = { failures: 0, until: 0 };

  // Cross-site protection: every form post must come from this same site.
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const origin = req.headers.origin;
    if (origin && sameHost(origin, req.headers.host)) return next();
    res.status(403).type('html').send(page({ title: 'Refused', body: '<p>This form must be sent from the see.tv admin pages.</p>' }));
  });

  app.get('/login', (req, res) => res.type('html').send(loginPage()));

  app.post('/login', (req, res) => {
    if (now() < lockout.until) {
      return res.status(429).type('html').send(loginPage('Too many wrong passwords. Try again in 15 minutes.'));
    }
    if (!verifyPassword(req.body?.password ?? '', passwordHash)) {
      if (++lockout.failures >= MAX_FAILURES) {
        lockout.failures = 0;
        lockout.until = now() + LOCK_MS;
      }
      return res.status(401).type('html').send(loginPage('Wrong password.'));
    }
    lockout.failures = 0;
    const token = sessions.create();
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', path: '/' });
    res.redirect(303, '/');
  });

  // Everything below needs a session.
  app.use((req, res, next) => (sessions.isValid(sessionToken(req)) ? next() : res.redirect(303, '/login')));

  app.post('/logout', (req, res) => {
    sessions.end(sessionToken(req));
    res.clearCookie(COOKIE, { path: '/' });
    res.redirect(303, '/login');
  });

  app.get('/', async (req, res) => {
    const free = await freeDiskBytes();
    const rows = catalogue.listAll().map(v => `
  <tr>
    <td>${escapeHtml(v.title)}</td>
    <td>${statusCell(v, queue, now())}</td>
    <td><a href="/videos/${v.id}/edit">Edit</a></td>
  </tr>`).join('');
    const busy = catalogue.listAll().some(v => v.status === VideoStatus.uploaded || v.status === VideoStatus.converting);
    res.type('html').send(page({ title: 'Admin', refreshSeconds: busy ? 5 : 0, body: `
<h1>Videos</h1>
<p class="disk">${formatBytes(free)} free on the video disk${free < KEEP_FREE_BYTES ? ' — uploads are paused until more space is free' : ''}. ${queue.length ? `${queue.length} conversion(s) in progress.` : ''}</p>
<p><a class="button" href="/upload">Upload a video</a></p>
<table class="admin-list"><thead><tr><th>Title</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>
<form method="post" action="/logout"><button>Log out</button></form>` }));
  });

  app.get('/upload', (req, res) => res.type('html').send(uploadPage()));

  app.post('/upload', async (req, res, next) => {
    try {
      const incoming = Number(req.headers['content-length']);
      if (!incoming) return res.status(411).type('html').send(uploadPage('The browser did not say how large the upload is.'));
      if ((await freeDiskBytes()) - incoming < KEEP_FREE_BYTES) {
        // Read and discard the body (nothing is written) so the browser shows this page, not a dropped connection.
        req.resume();
        await new Promise(resolve => { req.once('end', resolve); req.once('close', resolve); });
        return res.status(507).type('html').send(uploadPage(`Not enough disk space: at least ${formatBytes(KEEP_FREE_BYTES)} must stay free after the upload.`));
      }
      const upload = await receiveUpload(req, { originalsDir, thumbnailsDir, maxVideoBytes: MAX_VIDEO_BYTES });
      const details = readVideoDetails(upload.fields);
      if (details.error) throw new UploadError(400, details.error);
      const id = catalogue.addVideo({
        ...details,
        status: VideoStatus.uploaded,
        originalFile: upload.originalFile,
        thumbnailFile: upload.thumbnailFile,
      });
      queue.enqueue(id);
      res.redirect(303, '/');
    } catch (err) {
      if (!(err instanceof UploadError)) return next(err);
      res.status(err.status).type('html').send(uploadPage(err.message));
    }
  });

  app.get('/videos/:id/edit', (req, res, next) => {
    const video = findFromParam(catalogue, req.params.id);
    if (!video) return next();
    res.type('html').send(editPage(video));
  });

  app.post('/videos/:id', (req, res, next) => {
    const video = findFromParam(catalogue, req.params.id);
    if (!video) return next();
    const details = readVideoDetails(req.body ?? {}, video.language);
    if (details.error) return res.status(400).type('html').send(editPage(video, details.error));
    catalogue.update(video.id, details);
    res.redirect(303, '/');
  });

  app.post('/videos/:id/delete', async (req, res, next) => {
    const video = findFromParam(catalogue, req.params.id);
    if (!video) return next();
    if (video.status === VideoStatus.converting) {
      return res.status(409).type('html').send(editPage(video, 'Wait until the conversion has finished, then delete.'));
    }
    catalogue.remove(video.id);
    await Promise.all([
      video.originalFile && rm(join(originalsDir, video.originalFile), { force: true }),
      video.videoFile && rm(join(videosDir, video.videoFile), { force: true }),
      video.thumbnailFile && rm(join(thumbnailsDir, video.thumbnailFile), { force: true }),
    ]);
    res.redirect(303, '/');
  });

  app.use((req, res) => {
    res.status(404).type('html').send(page({ title: 'Not found', body: '<p>This page does not exist. <a href="/">Back to videos</a></p>' }));
  });

  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).type('html').send(page({ title: 'Error', body: '<p>Something went wrong. Check the server log.</p>' }));
  });

  return app;
}

/** Status text for the admin list; a converting video gets a progress bar and time left. */
function statusCell(video, queue, nowMs) {
  if (video.status === VideoStatus.failed) {
    return `failed${video.error ? `<br><small class="error">${escapeHtml(video.error)}</small>` : ''}`;
  }
  if (video.status === VideoStatus.uploaded) return 'waiting to convert';
  if (video.status !== VideoStatus.converting) return escapeHtml(video.status);
  const fraction = queue.progressOf(video.id);
  if (fraction === null) return 'converting…';
  const percent = Math.floor(fraction * 100);
  const started = queue.startedAt(video.id);
  let left = '';
  if (started && fraction >= 0.02 && fraction < 1) {
    const elapsed = nowMs - started;
    const minutes = Math.ceil((elapsed / fraction - elapsed) / 60000);
    left = ` · about ${minutes} min left`;
  }
  return `converting <progress value="${Number(fraction.toFixed(3))}" max="1"></progress> ${percent}%${left}`;
}

/** Validates the title, description and language sent by the upload and edit forms. */
function readVideoDetails(fields, fallbackLanguage = 'en') {
  const title = String(fields.title ?? '').trim();
  if (!title) return { error: 'A title is required.' };
  if (title.length > MAX_TITLE) return { error: `The title is too long (${MAX_TITLE} characters at most).` };
  return {
    title,
    description: String(fields.description ?? '').trim().slice(0, MAX_DESCRIPTION),
    language: LANGUAGES[fields.language] ? fields.language : fallbackLanguage,
  };
}

function languageOptions(selected) {
  return Object.entries(LANGUAGES)
    .map(([code, name]) => `<option value="${code}"${code === selected ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');
}

function editPage(video, message = '') {
  const languages = languageOptions(video.language);
  return page({ title: 'Edit', body: `
<h1>Edit video</h1>
${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
<p>Status: ${escapeHtml(video.status)}</p>
<form method="post" action="/videos/${video.id}" class="stack">
  <label>Title <input name="title" maxlength="${MAX_TITLE}" required value="${escapeHtml(video.title)}"></label>
  <label>Description <textarea name="description" rows="5" maxlength="${MAX_DESCRIPTION}">${escapeHtml(video.description)}</textarea></label>
  <label>Language <select name="language">${languages}</select></label>
  <button>Save</button>
</form>
<form method="post" action="/videos/${video.id}/delete" class="danger">
  <button${video.status === VideoStatus.converting ? ' disabled' : ''}>Delete this video and its files</button>
</form>
<p><a href="/">Back to videos</a></p>` });
}

/** Any video (whatever its status) from a URL id; null unless the id is a plain positive integer. */
function findFromParam(catalogue, param) {
  if (!/^[1-9][0-9]{0,15}$/.test(param)) return null;
  return catalogue.find(Number(param));
}

function uploadPage(message = '') {
  const languages = languageOptions('en');
  return page({ title: 'Upload', body: `
<h1>Upload a video</h1>
${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
<form method="post" action="/upload" enctype="multipart/form-data" class="stack">
  <label>Video file <input type="file" name="video" accept="${VIDEO_EXTENSIONS.join(',')},video/*" required></label>
  <label>Thumbnail (JPEG, PNG or WebP) <input type="file" name="thumbnail" accept=".jpg,.jpeg,.png,.webp" required></label>
  <label>Title <input name="title" maxlength="${MAX_TITLE}" required></label>
  <label>Description <textarea name="description" rows="5" maxlength="${MAX_DESCRIPTION}"></textarea></label>
  <label>Language <select name="language">${languages}</select></label>
  <button>Upload</button>
</form>
<p><a href="/">Back to videos</a></p>` });
}


function loginPage(message = '') {
  return page({ title: 'Admin login', body: `
<h1>Admin login</h1>
${message ? `<p class="error">${escapeHtml(message)}</p>` : ''}
<form method="post" action="/login" class="stack">
  <label>Password <input type="password" name="password" autocomplete="current-password" required autofocus></label>
  <button>Log in</button>
</form>` });
}

/** True when a browser Origin header names this same host (scheme ignored: Tailscale serves it over HTTPS). */
function sameHost(origin, host) {
  try { return new URL(origin).host === host; } catch { return false; }
}

function hostnameOf(host) {
  try { return new URL(`http://${host}`).hostname; } catch { return null; }
}

function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed cookies */ }
  }
  return cookies;
}
