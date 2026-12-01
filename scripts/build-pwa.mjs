import { mkdir, cp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { CloudAPI } from '../src/services/cloud-api.js';

const output = process.argv[2] && resolve(process.argv[2]);
const config = { url: process.env.JPHINANCE_SUPABASE_URL, key: process.env.JPHINANCE_SUPABASE_PUBLISHABLE_KEY };
if (!output || !config.url || !config.key) {
  throw Error('Informe a pasta de saída, JPHINANCE_SUPABASE_URL e JPHINANCE_SUPABASE_PUBLISHABLE_KEY.');
}
const api = new CloudAPI(config);

await mkdir(output, {recursive: true});
for (const path of ['index.html', 'manifest.json', 'sw.js', 'src', 'assets']) {
  await cp(new URL('../' + path, import.meta.url), join(output, path), {recursive: true});
}
await writeFile(join(output, 'src/services/cloud-config.js'), 'export const cloudConfig = ' + JSON.stringify(config) + ';\n');
await writeFile(join(output, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${api.origin} https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
/sw.js
  Cache-Control: no-cache
/src/services/cloud-config.js
  Cache-Control: no-cache
`);
