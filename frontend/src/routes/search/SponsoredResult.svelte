<script lang="ts">
  import { onMount } from 'svelte';
  import { resultsInNewTab } from '$lib/stores';

  export let query: string;
  export let language: 'en' | 'es';
  export let visitor: string;

  type SponsoredAd = {
    title: string;
    description: string;
    label: string;
    destination: string;
    token: string;
    expiresAt: number;
  };

  let ad: SponsoredAd | null = null;
  let slot: HTMLDivElement;

  onMount(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const device = window.matchMedia('(min-width: 1024px)').matches ? 'desktop' :
      window.matchMedia('(min-width: 768px)').matches ? 'tablet' : 'mobile';
    const rail = window.matchMedia('(min-width: 1100px)');
    let expiry: number | undefined;

    async function load() {
      const position = rail.matches ? 'rail' : 'below_results';
      const response = await fetch('/api/web/sponsored', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'search', query, language, visitor_id: visitor, device_type: device, pilot_position: position }),
        signal,
      });
      if (response.status !== 200) return;
      const decision: SponsoredAd = await response.json();
      if (signal.aborted || document.visibilityState !== 'visible' || rail.matches !== (position === 'rail')) return;
      // The desktop rail is out of flow. On smaller screens the card must not
      // move pagination or the footer once the reader can see this position.
      if (!rail.matches && slot.getBoundingClientRect().top < window.innerHeight) return;
      ad = decision;
      expiry = window.setTimeout(() => { ad = null; }, Math.max(0, decision.expiresAt - Date.now()));
    }

    if ('IntersectionObserver' in window) void load().catch(() => {});
    return () => {
      controller.abort();
      window.clearTimeout(expiry);
    };
  });

  function track(node: HTMLElement, impression_token: string) {
    let visible = false;
    let measured = false;
    let timer: number | undefined;

    function send(event: 'render' | 'impression') {
      return fetch('/api/web/sponsored', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, impression_token }),
        keepalive: true,
      }).then(response => response.ok, () => false);
    }

    const rendered = send('render');
    function reset() {
      window.clearTimeout(timer);
      timer = undefined;
    }
    function update(entries: IntersectionObserverEntry[]) {
      // Treat a brief threshold exit as a fresh interval even if the observer
      // delivers both the exit and the re-entry in one callback.
      for (const entry of entries) {
        visible = entry.isIntersecting && entry.intersectionRatio >= 0.5;
        if (!visible) reset();
      }
      if (visible && !measured && timer === undefined && document.visibilityState === 'visible') {
        timer = window.setTimeout(() => {
          const completed = timer;
          const entries = observer.takeRecords();
          if (entries.length) update(entries);
          if (!visible || document.visibilityState !== 'visible' || timer !== completed) return;
          measured = true;
          reset();
          void rendered.then(ok => { if (ok) return send('impression'); });
        }, 1000);
      }
    }

    const observer = new IntersectionObserver(update, { threshold: 0.5 });
    function visibilityChanged() {
      reset();
      visible = false;
      observer.disconnect();
      if (!measured && document.visibilityState === 'visible') observer.observe(node);
    }
    visibilityChanged();
    document.addEventListener('visibilitychange', visibilityChanged);
    return {
      destroy() {
        reset();
        observer.disconnect();
        document.removeEventListener('visibilitychange', visibilityChanged);
      },
    };
  }
</script>

<div class="sponsored-slot" bind:this={slot}>
  {#if ad}
    <aside class="sponsored-card" aria-label={ad.label} use:track={ad.token}>
      <p class="disclosure">{ad.label}</p>
      <a href={ad.destination} rel="sponsored noopener" referrerpolicy="origin"
         target={$resultsInNewTab ? '_blank' : undefined}>{ad.title}</a>
      {#if ad.description}<p>{ad.description}</p>{/if}
    </aside>
  {/if}
</div>

<style>
  .sponsored-card { border: 1px solid var(--color-rule); background: var(--color-paper-soft); border-radius: 12px; padding: 16px; margin-top: 24px; overflow-wrap: anywhere; }
  .sponsored-card p { margin: 8px 0 0; font-size: 14px; color: var(--color-ink-soft); }
  .sponsored-card .disclosure { margin: 0 0 6px; font-size: 12px; font-weight: 700; color: var(--color-ink); }
  .sponsored-card a { color: var(--color-link); font-size: 18px; }
  @media (min-width: 1100px) {
    .sponsored-slot { position: absolute; inset-inline-start: calc(100% + 28px); top: 0; width: clamp(230px, 22vw, 300px); }
    .sponsored-card { margin-top: 0; }
  }
</style>
