<script lang="ts">
  import { browser, type Browser } from '#imports';
  import { i18n } from '#i18n';
  import type { CssMap, ElementDetails } from '../../../lib/element/types';
  import { sendToFrame } from '../../../lib/ext/messaging';
  import Section from '../Section.svelte';
  import { panel } from '../store.svelte';

  /** Same element, another tab (local vs production): the computed values that differ. */
  let { el }: { el: ElementDetails } = $props();

  type Row = { property: string; a: string; b: string };
  type PageTab = { id: number; title: string; url: string };
  /** null until asked: pinging every tab on each selection would be wasteful. */
  let tabs = $state<PageTab[] | null>(null);
  let tabId = $state<number | null>(null);
  let selector = $state('');
  let rows = $state<Row[] | null>(null);
  let error = $state('');
  let busy = $state(false);

  // a new selection starts over with its own path
  $effect(() => {
    selector = el.selector;
    rows = null;
    error = '';
  });

  async function loadTabs() {
    // no `tabs` permission: titles and urls come from the tabs where Pixmeter is on
    const all = await browser.tabs.query({}).catch(() => [] as Browser.tabs.Tab[]);
    const found = await Promise.all(
      all
        .filter((t) => t.id !== undefined && t.id !== panel.tabId && !t.discarded)
        .map(async (t) => {
          const p = await sendToFrame(t.id!, 0, 'ping').catch(() => undefined);
          return p?.active ? { id: t.id!, title: p.title ?? '', url: p.url ?? '' } : null;
        }),
    );
    tabs = found.filter((t): t is PageTab => !!t);
    if (tabId === null || !tabs.some((t) => t.id === tabId)) tabId = tabs[0]?.id ?? null;
    if (tabs.length && !rows && !error) await run();
  }

  const flat = (d: { css: CssMap; before?: CssMap; after?: CssMap }) => {
    const out: CssMap = { ...d.css };
    for (const k of ['before', 'after'] as const)
      for (const [p, v] of Object.entries(d[k] ?? {})) out[`::${k} ${p}`] = v;
    return out;
  };

  async function run() {
    if (tabId === null) return;
    busy = true;
    error = '';
    rows = null;
    try {
      const r = await sendToFrame(tabId, 0, 'css_of', selector.trim()).catch(() => undefined);
      if (!r) error = i18n.t('panel.compareInactive');
      else if ('error' in r) error = i18n.t('panel.compareNotFound');
      else {
        const a = flat(el);
        const b = flat(r);
        rows = [...new Set([...Object.keys(a), ...Object.keys(b)])]
          .filter((p) => (a[p] ?? '') !== (b[p] ?? ''))
          .map((p) => ({ property: p, a: a[p] ?? '—', b: b[p] ?? '—' }));
      }
    } finally {
      busy = false;
    }
  }

  const label = (t: PageTab) => {
    let host = t.url;
    try {
      host = new URL(t.url).host || t.url;
    } catch {
      /* keep the raw url */
    }
    return t.title ? `${t.title} — ${host}` : host;
  };
</script>

<Section id="compareTab" title={i18n.t('panel.compareTab')}>
  <div class="flex flex-col gap-2" data-compare>
    {#if tabs === null}
      <button
        type="button"
        class="self-start rounded-btn border border-line px-3 py-1 font-medium"
        data-compare-start
        onclick={loadTabs}>{i18n.t('panel.compareChooseTab')}</button
      >
    {:else if tabs.length}
      <select
        class="w-full truncate rounded-btn border border-line bg-transparent px-2 py-1"
        bind:value={tabId}
        onfocus={loadTabs}
      >
        {#each tabs as t (t.id)}<option value={t.id}>{label(t)}</option>{/each}
      </select>
      <div class="flex gap-2">
        <input
          class="min-w-0 flex-1 rounded-btn border border-line bg-transparent px-2 py-1 font-mono text-[11px]"
          bind:value={selector}
          spellcheck="false"
          aria-label="selector"
        />
        <button
          type="button"
          class="rounded-btn bg-accent px-3 py-1 font-medium text-white disabled:opacity-50"
          disabled={busy || tabId === null || !selector.trim()}
          onclick={run}>{i18n.t('panel.compareRun')}</button
        >
      </div>
    {:else}
      <div class="text-fg-muted">{i18n.t('panel.compareNoTabs')}</div>
    {/if}
    {#if error}<div class="text-fg-muted" data-compare-error>{error}</div>{/if}
    {#if rows}
      {#if rows.length}
        <table class="w-full table-fixed font-mono text-[11px]">
          <thead class="font-sans text-fg-muted">
            <tr
              ><th class="w-1/3 text-left font-normal"></th><th class="text-left font-normal"
                >{i18n.t('panel.compareThis')}</th
              ><th class="text-left font-normal">{i18n.t('panel.compareOther')}</th></tr
            >
          </thead>
          <tbody>
            {#each rows as r (r.property)}
              <tr class="border-t border-line align-top" data-diff={r.property}>
                <td class="truncate py-0.5 pr-2 text-sky-300 light:text-sky-700" title={r.property}
                  >{r.property}</td
                >
                <td class="py-0.5 pr-2 break-all">{r.a}</td>
                <td class="py-0.5 break-all">{r.b}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <div class="text-fg-muted">{i18n.t('panel.compareSame')}</div>
      {/if}
    {/if}
  </div>
</Section>
