import { loadConfig } from './config.js';
import { openDatabase } from './db.js';
import { createCatalogue } from './catalogue.js';
import { createPublicApp } from './public-app.js';

const config = loadConfig();
const catalogue = createCatalogue(openDatabase(config.databaseFile));
const site = createPublicApp({ catalogue, dataDir: config.dataDir, staticDir: config.staticDir });

// Bound to 127.0.0.1 only: the internet reaches it later through Tailscale Funnel, never directly.
site.listen(config.publicPort, '127.0.0.1', () => {
  console.log(`see.tv public site: http://127.0.0.1:${config.publicPort}`);
});
