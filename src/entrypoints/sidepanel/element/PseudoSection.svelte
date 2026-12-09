<script lang="ts">
  import { i18n } from '#i18n';
  import { formatCss } from '../../../lib/style/color';
  import type { CssMap } from '../../../lib/element/types';
  import Section from '../Section.svelte';
  import { panel } from '../store.svelte';
  import CopyButton from './CopyButton.svelte';
  import Swatch from './Swatch.svelte';

  /** ::before / ::after at a glance: size, placement, colours (the Code section has every value). */
  let { before, after }: { before?: CssMap; after?: CssMap } = $props();
  const fmt = $derived(panel.prefs.colorFormat);
  const items = $derived(
    [
      ['::before', before],
      ['::after', after],
    ].filter((p): p is [string, CssMap] => !!p[1]),
  );

  const firstColor = (v = '') => v.match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}\b/i)?.[0] ?? '';
  const size = (c: CssMap) =>
    c.width || c.height ? `${c.width ?? 'auto'} × ${c.height ?? 'auto'}` : '';
  const offsets = (c: CssMap) =>
    (['top', 'right', 'bottom', 'left'] as const)
      .filter((k) => c[k] && c[k] !== 'auto')
      .map((k) => `${k} ${c[k]}`)
      .join(', ');
  const position = (c: CssMap) => [c.position, offsets(c)].filter(Boolean).join(' · ');
  const text = (c: CssMap) =>
    Object.entries(c)
      .map(([p, v]) => `${p}: ${v};`)
      .join('\n');
</script>

<Section id="pseudo" title={i18n.t('panel.pseudoElements')} count={items.length}>
  <div class="flex flex-col gap-3">
    {#each items as [name, c] (name)}
      {@const bg = firstColor(c['background'] ?? c['background-color'])}
      <div class="font-mono text-[11px]" data-pseudo={name}>
        <div class="mb-1 flex items-center gap-2">
          <span class="text-accent">{name}</span>
          {#if c.content}<span class="truncate text-fg-muted">content: {c.content}</span>{/if}
          <span class="ml-auto"><CopyButton text={() => text(c)} /></span>
        </div>
        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 tabular-nums">
          {#if size(c)}
            <dt class="font-sans text-fg-muted">{i18n.t('panel.pseudoSize')}</dt>
            <dd>{size(c)}</dd>
          {/if}
          {#if position(c)}
            <dt class="font-sans text-fg-muted">{i18n.t('panel.pseudoPosition')}</dt>
            <dd class="truncate">{position(c)}</dd>
          {/if}
          {#if bg}
            <dt class="font-sans text-fg-muted">{i18n.t('panel.pseudoBackground')}</dt>
            <dd class="flex items-center gap-1.5">
              <Swatch color={bg} size="size-3" /><span class="truncate">{formatCss(bg, fmt)}</span>
            </dd>
          {/if}
          {#if c.color}
            <dt class="font-sans text-fg-muted">{i18n.t('panel.color')}</dt>
            <dd class="flex items-center gap-1.5">
              <Swatch color={c.color} size="size-3" /><span>{formatCss(c.color, fmt)}</span>
            </dd>
          {/if}
          {#each ['border', 'border-radius', 'box-shadow', 'margin', 'padding'] as p (p)}
            {#if c[p]}
              <dt class="font-sans text-fg-muted">{p}</dt>
              <dd class="truncate">{c[p]}</dd>
            {/if}
          {/each}
        </dl>
      </div>
    {/each}
  </div>
</Section>
