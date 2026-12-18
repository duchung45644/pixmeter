<script lang="ts">
  import { i18n } from '#i18n';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { sendToBackground } from '../../lib/ext/messaging';
  import McpPrompt from '../../ui/McpPrompt.svelte';
  import { onMount } from 'svelte';
  import { isProtocolReject, RETRY_REJECTED_MS } from '../../lib/mcp/status';
  import { mcp, pokeSocket, setStatus } from './dock.svelte';

  // port of renderMcpPopover (content.js:31171), without agent logos (Q7 b)
  const s = $derived(mcp.status);
  let setup = $state<{ prompt: string; pair: string } | null>(null);
  let busy = $state(false);

  $effect(() => {
    if (s.connected || setup) return;
    void sendToBackground('mcp_prompt').then(
      (p) => (setup = p ?? null),
      () => {},
    );
  });

  // opened while backing off: dial now rather than after the next timer (the agent may be up)
  onMount(() => {
    if (mcp.status.waiting) void pokeSocket();
  });

  // refused for the token: try again every few seconds, so running `pair` is all it takes
  $effect(() => {
    if (!s.rejected || !s.intent || isProtocolReject(s)) return;
    const t = setInterval(() => void pokeSocket(), RETRY_REJECTED_MS);
    return () => clearInterval(t);
  });

  async function run(type: 'mcp_connect' | 'mcp_disconnect') {
    busy = true;
    try {
      setStatus(await sendToBackground(type).catch(() => null));
    } finally {
      busy = false;
    }
  }
  const btn = 'rounded-btn border border-line px-3 py-1 text-[12px] font-medium hover:bg-line';
</script>

<div class="flex w-75 flex-col gap-2 text-[12px]" data-mcp-popover>
  <div class="text-[13px] font-semibold">{i18n.t('mcp.dockTitle')}</div>
  {#if s.connected}
    {#if s.clients.length > 1}
      <div class="text-fg-muted" data-mcp-sessions>
        {i18n.t('mcp.sessions', [String(s.clients.length)])}
      </div>
      <ul class="flex flex-col gap-1">
        {#each s.clients as c, i (i)}
          <li class="flex flex-col" data-mcp-agent>
            <div class="flex items-baseline justify-between gap-2">
              <span class="truncate font-medium" title={c.label}
                >{c.label || c.name || i18n.t('mcp.unknownAgent')}</span
              >
              <span class="shrink-0 text-fg-muted">
                {c.tabs ? i18n.t('mcp.sessionTabs', [String(c.tabs)]) : i18n.t('mcp.sessionNoTabs')}
              </span>
            </div>
            {#if c.label}
              <span class="truncate text-[11px] text-fg-muted"
                >{c.name}{#if c.version}&nbsp;<span class="font-mono">{c.version}</span>{/if}</span
              >
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <div class="flex items-baseline justify-between gap-2">
        <span class="truncate font-medium" data-mcp-agent
          >{s.clients[0]?.label
            ? `${s.clients[0].label} · ${s.clients[0].name}`
            : s.clients[0]?.name || s.client?.name || i18n.t('mcp.unknownAgent')}</span
        >
        {#if s.client?.version}<span class="font-mono text-fg-muted">{s.client.version}</span>{/if}
      </div>
    {/if}
    {#if s.serverVersion}
      <div class="font-mono text-fg-muted">MCP {s.serverVersion}</div>
    {/if}
    {#if s.versionMismatch}
      <div class="flex items-center gap-1.5 text-amber-500" data-mcp-outdated>
        <TriangleAlert size={14} />{i18n.t('mcp.outdated')}
      </div>
    {/if}
    <button
      type="button"
      class={btn}
      data-action="mcp-disconnect"
      disabled={busy}
      onclick={() => void run('mcp_disconnect')}>{i18n.t('options.mcpDisconnect')}</button
    >
  {:else if s.rejected && s.intent}
    <div class="flex items-start gap-1.5 text-red-500" data-mcp-rejected>
      <TriangleAlert size={14} class="mt-px shrink-0" />
      <span
        >{isProtocolReject(s) ? i18n.t('mcp.rejectedProtocol') : i18n.t('mcp.rejectedToken')}</span
      >
    </div>
    {#if s.rejectReason}
      <div class="font-mono text-fg-muted" data-mcp-reject-reason>{s.rejectReason}</div>
    {/if}
    {#if setup && !isProtocolReject(s)}
      <McpPrompt prompt={setup.pair} hint={i18n.t('mcp.pairHint')} />
    {/if}
    <div class="flex gap-2">
      <button
        type="button"
        class="{btn} flex-1"
        data-action="mcp-retry"
        disabled={busy}
        onclick={() => void run('mcp_connect')}>{i18n.t('mcp.retry')}</button
      >
      <button
        type="button"
        class="{btn} flex-1"
        data-action="mcp-disconnect"
        disabled={busy}
        onclick={() => void run('mcp_disconnect')}>{i18n.t('options.mcpDisconnect')}</button
      >
    </div>
  {:else}
    {#if setup}<McpPrompt prompt={setup.prompt} />{/if}
    {#if s.waiting}
      <div class="flex items-baseline justify-between gap-2 text-fg-muted" data-mcp-waiting>
        <span>{i18n.t('mcp.waitingForAgent')}</span>
        <button
          type="button"
          class="underline hover:text-fg"
          data-action="mcp-retry-now"
          onclick={() => void pokeSocket()}>{i18n.t('mcp.retryNow')}</button
        >
      </div>
    {/if}
    <button
      type="button"
      class={btn}
      data-action={s.intent ? 'mcp-disconnect' : 'mcp-connect'}
      disabled={busy}
      onclick={() => void run(s.intent ? 'mcp_disconnect' : 'mcp_connect')}
      >{s.intent ? i18n.t('options.mcpDisconnect') : i18n.t('options.mcpConnect')}</button
    >
  {/if}
</div>
