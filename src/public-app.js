import express from 'express';
import { join } from 'node:path';
import { mediaDirs } from './config.js';
import { escapeHtml, page } from './html.js';

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

/** The public website: read-only pages and media for anyone with the link. */
export function createPublicApp({ catalogue, dataDir, staticDir = join(import.meta.dirname, '..', 'public') }) {
  const { videosDir, thumbnailsDir } = mediaDirs(dataDir);
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set(SECURITY_HEADERS); next(); });
  app.use('/static', express.static(staticDir, { maxAge: '1h', dotfiles: 'deny', index: false }));

  app.get('/', (req, res) => {
    const videos = catalogue.listReady();
    const cards = videos.map(v => `
  <li class="card">
    <a href="/watch/${v.id}">
      <img src="/media/thumbnails/${v.id}?v=${encodeURIComponent(v.thumbnailFile ?? '')}" alt="" loading="lazy">
      <span class="title">${escapeHtml(v.title)}</span>
    </a>
  </li>`).join('');
    const body = videos.length
      ? `<ul class="catalogue">${cards}\n</ul>`
      : '<p class="empty">No videos yet.</p>';
    res.type('html').send(page({ body }));
  });

  app.get('/watch/:id', (req, res, next) => {
    const video = findReadyFromParam(catalogue, req.params.id);
    if (!video) return next();
    const body = `
<article class="watch">
  <video controls preload="metadata" src="/media/videos/${video.id}?v=${encodeURIComponent(video.videoFile)}" poster="/media/thumbnails/${video.id}?v=${encodeURIComponent(video.thumbnailFile ?? '')}"></video>
  <h1>${escapeHtml(video.title)}</h1>
  <p class="description">${escapeHtml(video.description)}</p>
</article>`;
    res.type('html').send(page({ title: video.title, body }));
  });

  app.get('/media/videos/:id', mediaRoute(catalogue, videosDir, 'videoFile'));
  app.get('/media/thumbnails/:id', mediaRoute(catalogue, thumbnailsDir, 'thumbnailFile'));

  app.use((req, res) => {
    res.status(404).type('html').send(page({ title: 'Not found', body: '<p>This page does not exist.</p>' }));
  });

  // Never show internal errors to visitors; log them for the admin instead.
  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).type('html').send(page({ title: 'Error', body: '<p>Something went wrong. Please try again later.</p>' }));
  });

  return app;
}

/**
 * Serves one media file of a ready video, from one folder. Only plain file names
 * are accepted, so a stored name can never point outside the folder. Express
 * handles Range requests (seeking); ETags let browsers revalidate after a short cache.
 */
function mediaRoute(catalogue, folder, field) {
  return (req, res, next) => {
    const fileName = findReadyFromParam(catalogue, req.params.id)?.[field];
    if (!fileName || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fileName) || fileName.includes('..')) return next();
    res.sendFile(fileName, { root: folder, dotfiles: 'deny', maxAge: '1h' }, err => {
      if (err && !res.headersSent) next();
    });
  };
}

/** Looks up a ready video from a URL id; null unless the id is a plain positive integer. */
function findReadyFromParam(catalogue, param) {
  if (!/^[1-9][0-9]{0,15}$/.test(param)) return null;
  return catalogue.findReady(Number(param));
}
