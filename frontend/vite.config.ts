import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { CloudAPI } from './src/services/cloud-api.js';

function offlineBuild(): Plugin {
  let output: string;
  return {
    name: 'jphinance-offline-build',
    apply: 'build',
    configResolved(config) {
      output = resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
        .flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
      const files = walk(output).filter(path => !path.endsWith('/sw.js')).sort();
      const names = files.map(path => './' + relative(output, path).replaceAll('\\', '/'));
      const hash = createHash('sha256');
      for (const path of files) hash.update(relative(output, path)).update(readFileSync(path));
      const cache = 'jphinance-react-' + hash.digest('hex').slice(0, 20);
      // Include legacy Apple icon query URLs and brand mask query for immutable installs.
      const icons = names.filter(name => /assets\/(?:JPCoin|icon-\d+)\.png$/.test(name))
        .map(name => name + '?v=jp-squirrel-white-1');
      const assets = ['./', ...names, ...icons];
      writeFileSync(join(output, 'sw.js'), `const CACHE = ${JSON.stringify(cache)};
const ASSETS = ${JSON.stringify(assets)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('jphinance-') && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.open(CACHE).then(cache => cache.match('./index.html'))));
  } else {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(request).then(hit => hit || fetch(request))));
  }
});
`);
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = {...loadEnv(mode, process.cwd(), ''), ...process.env};
  const vars = {
    VITE_JPHINANCE_SUPABASE_URL: env.VITE_JPHINANCE_SUPABASE_URL || env.JPHINANCE_SUPABASE_URL || '',
    VITE_JPHINANCE_SUPABASE_PUBLISHABLE_KEY: env.VITE_JPHINANCE_SUPABASE_PUBLISHABLE_KEY || env.JPHINANCE_SUPABASE_PUBLISHABLE_KEY || '',
    VITE_JPHINANCE_API_URL: env.VITE_JPHINANCE_API_URL || env.JPHINANCE_API_URL || ''
  };
  const url = vars.VITE_JPHINANCE_SUPABASE_URL;
  const key = vars.VITE_JPHINANCE_SUPABASE_PUBLISHABLE_KEY;
  if (Boolean(url) !== Boolean(key) || (key && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)))
    throw Error('Configure a URL e a chave publicável do Supabase (sb_publishable_...).');
  if (vars.VITE_JPHINANCE_API_URL && !url)
    throw Error('Configure o Supabase para usar a API Jphinance.');
  if (url && key) new CloudAPI({url, key, apiUrl: vars.VITE_JPHINANCE_API_URL || undefined});
  return {
    base: './',
    plugins: [react(), offlineBuild()],
    define: Object.fromEntries(Object.entries(vars).map(([key, value]) => [
      'import.meta.env.' + key, JSON.stringify(value)
    ]))
  };
});
