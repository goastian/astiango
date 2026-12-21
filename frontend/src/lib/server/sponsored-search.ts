import { env } from '$env/dynamic/private';

export const visitorPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const topics = ['technology', 'general'] as const;

export function adsOrigin() {
  try {
    const url = new URL(env.SEARCH_ADS_ORIGIN ?? '');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
        url.href === `${url.origin}/`) return url.origin;
  } catch {
    // An absent or invalid origin leaves the pilot disabled.
  }
}

export function sponsoredContext(query: string) {
  const normalized = query.trim().toLowerCase();
  if (!normalized || normalized.length > 255) return;
  for (const topic of topics) {
    const terms = env[`SEARCH_ADS_${topic.toUpperCase()}_TERMS`]?.split(',') ?? [];
    if (terms.some(term => term.trim().toLowerCase() === normalized)) return { topic, query: normalized };
  }
}

export async function sendToAds(
  origin: string,
  event: 'search' | 'render' | 'impression',
  payload: object,
  signal: AbortSignal,
) {
  return fetch(`${origin}/api/v1/ads/${event}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(event === 'search' ? 350 : 2000)]),
  });
}
