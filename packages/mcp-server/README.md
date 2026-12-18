# @pixmeter/mcp-server

Let an AI agent (Claude Code, Claude Desktop, Cursor, VS Code, …) see and work with the page open
in your browser through the [Pixmeter](https://github.com/duchung45644/pixmeter) extension: inspect
elements and their CSS, measure spacing, check contrast and accessibility, take screenshots, try CSS
changes live, and click, type and scroll.

The server speaks MCP over stdio to the agent and listens on `127.0.0.1` only for the extension.
Nothing leaves your machine.

## Setup

1. Install Pixmeter in Chrome or Edge and turn it on in a tab.
2. In Pixmeter, open the **MCP** popover on the dock and press **Copy**. The copied prompt holds
   your extension ID and a private token.
3. Paste it into your agent, or do its two steps yourself. Save the token once (every Pixmeter
   MCP server on this machine reads it from `~/.pixmeter/mcp-token`):

```sh
npx -y @pixmeter/mcp-server@^3.3.0 pair <token from Pixmeter>
```

Then add the server to the agent's config; it needs no token:

```json
{
  "mcpServers": {
    "Pixmeter": {
      "command": "npx",
      "args": ["-y", "@pixmeter/mcp-server@^3.3.0", "--extension-id", "<extension id>"]
    }
  }
}
```

Claude Code:

```sh
claude mcp add Pixmeter -- npx -y @pixmeter/mcp-server@^3.3.0 --extension-id <id>
```

4. Ask the agent to call `ping` to check the connection, then `list_tabs`.

When Pixmeter gets a new token (reinstalled, another browser profile), it shows the `pair` command
again: run it and Pixmeter reconnects within seconds. No config edit, no agent restart.

## Options

| Option                                           | Required | Description                                                                 |
| ------------------------------------------------ | -------- | --------------------------------------------------------------------------- |
| `--extension-id <id>`                            | yes      | The Pixmeter extension ID (32 letters a–p).                                 |
| `PIXMETER_MCP_TOKEN` (env)                       | no       | A token in the config instead of `pair`; both are accepted.                 |
| `--port <n>`                                     | no       | WebSocket port on 127.0.0.1 (default **47347**).                            |
| `--name <text>` or `PIXMETER_SESSION_NAME` (env) | no       | Name shown for this session in Pixmeter (default: the project folder name). |

## What the agent can do

- **Tabs:** list tabs, focus one, and (if you allow it in Pixmeter settings) turn Pixmeter on.
- **Tabs and drag:** `open_tab` opens a page in a tab of its own (when another session holds
  the one you wanted), and `drag_element` drags an element to another element or point (HTML5
  drag and drop, and pointer-based sliders and sortable lists).
- **Inspect:** element details and outline, matched CSS rules and specificity, layout, Tailwind
  classes, typography, colors, CSS variables, assets, breakpoints, detected technologies.
- **Measure:** distance in px between two elements (or to the parent's edges), the full box model of
  an element, every gap and inset between its children in one call, and the distance between any
  two points. `check_spacing_scale` lists margins, paddings and gaps that are off your spacing grid
  (4 px, or a token list).
- **Annotate:** `draw_annotations` puts measuring arrows, element frames and labels in an overlay on
  the page (nothing in the page changes); `clear_annotations` removes it.
- **Check:** text contrast against the real background (WCAG ratio, AA/AAA, suggested fix),
  accessibility and SEO issues, meta tags, page weight.
- **See:** screenshots of the page, one element or one area (with padding and 2×/4× zoom, with or
  without the annotations), returned as images; responsive mode with several
  viewports at once.
- **Compare:** `compare_screenshot` diffs the page against an earlier capture or a mockup file
  (`referencePath`, under 600 KB) and returns the percentage and a diff image.
- **Build from a mockup:** `set_overlay` puts a design image over the page at 1 design px = 1 CSS px,
  from a file or from an earlier capture (also of another tab); `get_overlay` reads the one the
  user placed. `compare_overlay` diffs the page against it without stretching and lists the regions
  that differ, each with the element there, the best-fitting shift and the page and design colours.
  It reports data only; the agent decides what to change.
- **Inspect:** `get_computed_styles` (chosen properties, many elements), `measure_alignment`,
  `compare_styles` (also across two tabs), `measure_children` (an element and its direct children in one
  call), `get_element_at_point`, `check_text_overflow`, `hover_element`, and
  `screenshot_at_breakpoints` (one image, a frame per width).
- **Find and wait:** `find_by_text`, `scroll_into_view`, and `wait_for` a selector or for the page to
  settle.
- **Edit:** apply styles, add rules, change classes, text or HTML live, and revert every edit.
- **Act:** click, type, press keys and scroll. These are ordinary DOM events, so sites that require
  trusted input ignore them.

## Security

- The socket binds to `127.0.0.1` and accepts only the Pixmeter extension (origin check) with the
  matching token.
- Every call is validated against the extension's own protocol before it is sent.
- Disconnect any time from the Pixmeter dock or settings.

## Requirements

Node.js 18 or newer. `measure_distance` and `check_contrast` need Pixmeter 1.2 or newer; the annotation, comparison, spacing and wait tools and the new `get_screenshot` options need a Pixmeter release after 1.2.0 (an older extension answers "Unknown action").

## Several agent sessions

Run as many agents as you like: the first server process holds the connection to the browser and
the others join it automatically (same token, same port). Each tab is used by one session at a
time; a session that finds a tab in use opens its own with `open_tab`. When the first agent exits,
its process keeps serving the others until they are gone; if it dies, another one takes over, keeps
each session's tabs, and commands sent during the handover wait for it. Every agent session must use
the same token, which `pair` takes care of; a session with a different one is refused with a message saying so.

A newer server that joins an older hub asks it to hand over and becomes the hub; the old process
carries on as a session. A hub that holds the port but stops answering is ended by the next server
that starts. To free the port by hand (a stuck or old hub):

```sh
npx @pixmeter/mcp-server stop            # add --port N if you changed it; --force skips the handover
```

With a token (from `pair` or `PIXMETER_MCP_TOKEN`), `stop` asks the hub to hand over (the agents keep working); without
it, or when the hub does not answer, it ends the process holding the port.
