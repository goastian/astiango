// Run after the production build: node tests/sponsored-search.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const host = '127.0.0.1';
const events = [];
const visitorId = '61147d84-783d-44e4-931f-f38c07620001';
let upstreamOrigin;
const upstream = createServer(async (request, response) => {
  const url = new URL(request.url, upstreamOrigin);
  const json = (status, payload) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(payload));
  };
  if (url.pathname === '/v1/web/search') {
    json(200, {
      version: 1, id: 'engine-fixture', wall_ms: 5, native_cpu_ms: 2, stages_ms: {},
      generation: 'fixture', has_more: true,
      results: Array.from({ length: 10 }, (_, index) => ({
        url: `${upstreamOrigin}/organic/${index}`, title: `${url.searchParams.get('q')} result ${index + 1}`, snippet: 'Fixture result',
      })),
    });
    return;
  }
  if (url.pathname.startsWith('/api/v1/ads/click/') || url.pathname.startsWith('/organic/')) {
    response.end('Fixture destination');
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString());
  events.push([url.pathname, payload]);
  if (url.pathname === '/api/v1/ads/search') {
    if (payload.query === 'slow') await delay(600);
    if (payload.query === 'broken') return json(503, {});
    return json(200, {
      contract_version: 'ads-channel-v1', format_id: 'sponsored_text_v1',
      ads: payload.query === 'empty' ? [] : [{
        title: `${payload.query} ad`, description: 'Fixture advertisement', disclosure_required: true,
        destination_url: `${upstreamOrigin}/api/v1/ads/click/fixture`, impression_token: 'fixture-token',
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }],
    });
  }
  json(201, {});
});
upstream.listen(0, host);
await once(upstream, 'listening');
upstreamOrigin = `http://${host}:${upstream.address().port}`;
const observation = await mkdtemp(join(tmpdir(), 'astiango-sponsored-'));
const port = process.env.FRONTEND_TEST_PORT || '18357';
const origin = `http://${host}:${port}`;
const env = {
  ...process.env, HOST: host, PORT: port, ORIGIN: origin,
  SEARCH_API_ORIGIN: upstreamOrigin, SEARCH_ADS_ORIGIN: upstreamOrigin,
  SEARCH_ADS_TECHNOLOGY_TERMS: 'browser,slow,empty,broken',
  FRONTEND_OBSERVATION_PATH: join(observation, 'status.json'),
};
const app = spawn(process.execPath, ['build/index.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
try {
  const [output] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  assert.match(output.toString(), /Listening on/, 'frontend started');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(id => localStorage.setItem('astiango.search-ad-pilot', id), visitorId);
  const page = await context.newPage();
  const errors = [];
  const browserRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', item => { if (item.type() === 'error') errors.push(item.text()); });
  page.on('response', item => { if (item.url().includes('/api/')) browserRequests.push([item.url(), item.status(), item.request().postData()]); });
  await page.goto(`${origin}/search?q=browser&ui_lang=es`);
  try {
    await page.getByText('Patrocinado', { exact: true }).waitFor({ timeout: 5000 });
  } catch (error) {
    const serialized = (await page.content()).match(/sponsoredLanguage:[^}]+/)?.[0];
    throw new Error(`Pilot card missing. Browser errors: ${JSON.stringify(errors)}; requests: ${JSON.stringify(browserRequests)}; upstream: ${JSON.stringify(events)}; data: ${serialized}`, { cause: error });
  }
  const impression = page.waitForResponse(item => item.url().endsWith('/api/web/sponsored') &&
    item.request().postDataJSON()?.event === 'impression');
  assert.equal(await page.locator('.web-result').count(), 10);
  const link = page.getByRole('link', { name: 'browser ad' });
  assert.equal(await link.getAttribute('href'), `${upstreamOrigin}/api/v1/ads/click/fixture`);
  assert.equal((await impression).status(), 204);
  assert.deepEqual(events.slice(0, 3).map(([path]) => path), [
    '/api/v1/ads/search', '/api/v1/ads/render', '/api/v1/ads/impression',
  ]);
  assert.equal(events[0][1].pilot_position, 'rail');
  assert.equal(events[0][1].pilot_topic, 'technology');

  for (const query of ['empty', 'broken', 'slow']) {
    const adResponse = page.waitForResponse(item => item.url().endsWith('/api/web/sponsored') &&
      item.request().postDataJSON()?.query === query);
    await page.locator('#searchbar').fill(query);
    await page.locator('#searchbar').press('Enter');
    await page.getByText(`${query} result 1`, { exact: true }).waitFor();
    assert.equal((await adResponse).status(), 204);
    assert.equal(await page.locator('.sponsored-card').count(), 0);
  }

  const pending = page.waitForRequest(item => item.url().endsWith('/api/web/sponsored') &&
    item.postDataJSON()?.query === 'slow');
  await page.goto(`${origin}/search?q=slow`);
  await pending;
  await page.locator('#searchbar').fill('not-allowlisted');
  await page.locator('#searchbar').press('Enter');
  await page.getByText('not-allowlisted result 1', { exact: true }).waitFor();
  assert.equal(await page.locator('.sponsored-card').count(), 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/search?q=browser`);
  const mobileAd = page.getByRole('link', { name: 'browser ad' });
  await mobileAd.waitFor({ state: 'attached' });
  assert.equal(events.findLast(([path]) => path.endsWith('/search'))[1].pilot_position, 'below_results');
  await mobileAd.scrollIntoViewIfNeeded();
  await page.waitForResponse(item => item.url().endsWith('/api/web/sponsored') &&
    item.request().postDataJSON()?.event === 'impression');

  const before = events.length;
  await page.goto(`${origin}/search?q=not-allowlisted`, { waitUntil: 'networkidle' });
  assert.equal(events.length, before);
  assert.equal(await page.locator('.sponsored-card').count(), 0);
  const control = await browser.newContext();
  await control.addInitScript(id => localStorage.setItem('astiango.search-ad-pilot', id), `${visitorId.slice(0,-1)}0`);
  const controlPage = await control.newPage();
  await controlPage.goto(`${origin}/search?q=browser`, { waitUntil: 'networkidle' });
  assert.equal(events.length, before);
  assert.equal(await controlPage.locator('.web-result').count(), 10);
  assert.equal(await controlPage.locator('link[rel=stylesheet][href*="/fonts."]').count(), 0);
  const chineseStyles = controlPage.waitForResponse(item => /\/fonts\.[^.]+\.css$/.test(item.url()));
  await controlPage.goto(`${origin}/search?q=browser&ui_lang=zh-CN`);
  assert.equal((await chineseStyles).status(), 200);
  assert.deepEqual(errors, []);
  console.log('Sponsored search: placement, disclosure, render/viewability, no fill, timeout, navigation, error and control passed.');
} finally {
  await browser?.close();
  if (app.exitCode === null) {
    const exited = once(app, 'exit');
    app.kill();
    await exited;
  }
  upstream.closeAllConnections();
  await new Promise(resolve => upstream.close(resolve));
  await rm(observation, { recursive: true, force: true });
}
