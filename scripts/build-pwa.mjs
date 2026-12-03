import { writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const output = process.argv[2] && resolve(process.argv[2]);
const url = process.env.JPHINANCE_SUPABASE_URL;
const key = process.env.JPHINANCE_SUPABASE_PUBLISHABLE_KEY;
const apiUrl = process.env.JPHINANCE_API_URL;
if (!output || !url || !key) {
  throw Error('Informe a pasta de saída, JPHINANCE_SUPABASE_URL e JPHINANCE_SUPABASE_PUBLISHABLE_KEY.');
}
if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
  throw Error('Use a chave publicável do Supabase.');
}
function origin(value) {
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw Error('Informe um endereço HTTPS de origem, sem credenciais, caminho ou parâmetros.');
  }
  return parsed.origin;
}
const supabaseOrigin = origin(url);
const apiOrigin = apiUrl ? origin(apiUrl) : '';
const frontend = fileURLToPath(new URL('../frontend/', import.meta.url));

const build = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['run', 'build', '--', '--outDir', output],
  {cwd: frontend, stdio: 'inherit', env: process.env});
if (build.error || build.status !== 0) {
  throw build.error || Error('Não foi possível gerar a versão do PWA.');
}
await writeFile(join(output, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ${supabaseOrigin} ${apiOrigin} https:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
/sw.js
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
`);
