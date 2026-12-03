// The deployment copies this file with the project's URL and publishable key.
import type { CloudConfig } from './cloud-api.js';

const env = import.meta.env;
const url = env?.VITE_JPHINANCE_SUPABASE_URL;
const key = env?.VITE_JPHINANCE_SUPABASE_PUBLISHABLE_KEY;
const apiUrl = env?.VITE_JPHINANCE_API_URL;
export const cloudConfig: CloudConfig | null = url && key ? {url, key, ...(apiUrl ? {apiUrl} : {})} : null;
