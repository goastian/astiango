import { redirect } from '@sveltejs/kit';
import { realSearch, SearchFailure, trafficFor } from '$lib/server/public-search';
import { adsOrigin, sponsoredContext } from '$lib/server/sponsored-search';
import { resolveLocale } from '../../../../packages/i18n';
import type { PageServerLoad } from './$types';
export const load: PageServerLoad = async ({ url, request, setHeaders }) => {
  if(!(url.searchParams.get('q')??'').trim()) redirect(303,'/');
  const query=url.searchParams.get('q')??'';
  const traffic = trafficFor(request);
  const start = performance.now();
  try {
    const result = await realSearch(url.searchParams, request.signal, traffic);
    setHeaders({
      'Cache-Control': 'no-store',
      'Server-Timing': `search_adapter;dur=${(performance.now() - start).toFixed(1)}, search_engine;dur=${result.durationMs}`,
    });
    const locale = resolveLocale(url.searchParams.get('ui_lang'));
    const pilot = traffic === 'user' && result.page === 1 && result.results.length > 0 &&
      !result.navigationHost && (locale === 'en' || locale === 'es') && adsOrigin() && sponsoredContext(query);
    return { query, result, failure: null, sponsoredLanguage: pilot ? locale : null };
  } catch (error) {
    setHeaders({ 'Cache-Control': 'no-store' });
    return {
      query, result: null, sponsoredLanguage: null,
      failure: { code: error instanceof SearchFailure ? error.code : 'api_unavailable', status: error instanceof SearchFailure ? error.status : 503 },
    };
  }
};
