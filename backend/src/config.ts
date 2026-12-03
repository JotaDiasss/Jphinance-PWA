export interface SupabaseConfig {
  origin: string;
  publishableKey: string;
}

export interface ServerConfig {
  supabase: SupabaseConfig;
  allowedOrigins: string[];
  host: string;
  port: number;
}

function origin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid origin in server configuration.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Only HTTPS origins and local HTTP origins are supported.');
  }
  return url.origin;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const url = env.JPHINANCE_SUPABASE_URL;
  const key = env.JPHINANCE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error('Configure the Supabase URL and a publishable key.');
  }

  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.');

  return {
    supabase: { origin: origin(url), publishableKey: key },
    allowedOrigins: [...new Set((env.JPHINANCE_ALLOWED_ORIGINS ?? '').split(',')
      .map(value => value.trim()).filter(Boolean).map(origin))],
    host: env.HOST || '127.0.0.1',
    port
  };
}
