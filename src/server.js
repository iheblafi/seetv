import { statfs } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createCatalogue } from './catalogue.js';
import { createPublicApp } from './public-app.js';
import { createAdminApp } from './admin-app.js';
import { createConversionQueue } from './conversion-queue.js';
import { createFfmpegConverter } from './ffmpeg-converter.js';

const config = loadConfig();
const catalogue = createCatalogue(openDatabase(config.databaseFile));

const queue = createConversionQueue({
  catalogue,
  convert: createFfmpegConverter({ ffmpegDir: config.ffmpegDir, originalsDir: config.originalsDir, videosDir: config.videosDir }),
});
queue.resumeUnfinished();

// Both servers listen on 127.0.0.1 only. The internet reaches the public one later
// through Tailscale Funnel; the admin one is never exposed publicly.
const site = createPublicApp({ catalogue, dataDir: config.dataDir, staticDir: config.staticDir });
site.listen(config.publicPort, '127.0.0.1', () => {
  console.log(`see.tv public site: http://127.0.0.1:${config.publicPort}`);
});

if (config.adminPasswordHash) {
  const admin = createAdminApp({
    catalogue,
    dataDir: config.dataDir,
    passwordHash: config.adminPasswordHash,
    queue,
    allowedHostnames: config.adminHostnames,
    freeDiskBytes: async () => {
      const s = await statfs(config.dataDir);
      return s.bavail * s.bsize;
    },
  });
  admin.listen(config.adminPort, '127.0.0.1', () => {
    console.log(`see.tv admin:       http://127.0.0.1:${config.adminPort}`);
  });
} else {
  console.log('Admin site is off: run "node scripts/set-admin-password.js" first.');
}
