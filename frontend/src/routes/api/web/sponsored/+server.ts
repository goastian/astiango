import { json } from '@sveltejs/kit';
import { adsOrigin, sendToAds, sponsoredContext, visitorPattern } from '$lib/server/sponsored-search';
import type { RequestHandler } from './$types';

const empty = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export const POST: RequestHandler = async ({ request, url }) => {
  if (request.headers.get('origin') !== url.origin) return new Response(null, { status: 403 });
  const origin = adsOrigin();
  if (!origin) return empty();

  let value;
  try {
    value = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!value || typeof value !== 'object') return new Response(null, { status: 400 });

  try {
    if (value.event === 'render' || value.event === 'impression') {
      const token = value.impression_token;
      if (typeof token !== 'string' || !token || token.length > 3000) return new Response(null, { status: 400 });
      const response = await sendToAds(origin, value.event, { impression_token: token }, request.signal);
      void response.body?.cancel().catch(() => {});
      return new Response(null, { status: response.ok ? 204 : 502 });
    }

    if (value.event !== 'search' || typeof value.query !== 'string' ||
        typeof value.visitor_id !== 'string' || !visitorPattern.test(value.visitor_id) ||
        !['mobile', 'tablet', 'desktop'].includes(value.device_type) ||
        !['rail', 'below_results'].includes(value.pilot_position) ||
        !['en', 'es'].includes(value.language)) return new Response(null, { status: 400 });
    const context = sponsoredContext(value.query);
    if (!context) return empty();
    const response = await sendToAds(origin, 'search', {
      query: context.query,
      pilot_topic: context.topic,
      pilot_position: value.pilot_position,
      visitor_id: value.visitor_id,
      device_type: value.device_type,
      language: value.language,
    }, request.signal);
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return empty();
    }
    const decision = await response.json();
    const ad = decision.ads?.[0];
    if (decision.contract_version !== 'ads-channel-v1' || decision.format_id !== 'sponsored_text_v1' ||
        !ad || ad.disclosure_required !== true ||
        typeof ad.title !== 'string' || !ad.title.trim() || ad.title.length > 120 ||
        typeof ad.description !== 'string' || ad.description.length > 360 ||
        typeof ad.impression_token !== 'string' || !ad.impression_token || ad.impression_token.length > 3000 ||
        typeof ad.expires_at !== 'number' || ad.expires_at * 1000 <= Date.now()) return empty();

    const target = new URL(ad.destination_url);
    if (target.origin !== origin || target.username || target.password ||
        !/^\/api\/v1\/ads\/click\/[^/]+$/.test(target.pathname)) return empty();
    return json({
      title: ad.title,
      description: ad.description,
      label: value.language === 'es' ? 'Patrocinado' : 'Sponsored',
      destination: target.href,
      token: ad.impression_token,
      expiresAt: ad.expires_at * 1000,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return value.event === 'search' ? empty() : new Response(null, { status: 502 });
  }
};
