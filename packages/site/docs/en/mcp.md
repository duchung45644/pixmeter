# MCP (AI agents)

Pixmeter can be driven by an AI agent (Claude Code, Cursor or any other client that speaks the Model Context Protocol). The agent can read pages, inspect elements, apply CSS, switch to responsive mode and take screenshots, through the same tools you use.

## How it works

```
agent ⇄ (stdio, MCP) ⇄ Pixmeter MCP server ⇄ (WebSocket) ⇄ extension ⇄ tab
```

The MCP server is a small Node program that runs on your computer. The agent starts it, and the extension connects to it at `ws://127.0.0.1:47347/pixmeter`. Nothing leaves your machine.

## Build the server

The server lives in the repository as `packages/mcp-server` (`@pixmeter/mcp-server`). It needs Node 18 or newer. From a checkout:

```sh
corepack pnpm install
corepack pnpm --filter @pixmeter/mcp-server build
```

The program is then `packages/mcp-server/dist/cli.js`.

## Connect

1. Turn Pixmeter on in a tab.
2. Open **More tools** and choose **Connect Agent** (the MCP item).
3. The popover shows **Paste this into your AI agent to connect it:** followed by a ready-made prompt that carries a pairing token (created once and kept on this device). Copy it with the copy button.
4. Click **Connect**.
5. Paste the prompt into your agent, or add the server to its configuration yourself (examples below).
6. While Pixmeter waits, the item reads **Waiting for agent** (**Waiting for your agent…** in the popover). Once the agent's server is running, it reads **MCP connected** and the popover shows the agent's name and version and the server version. The **More tools** button shows a dot.

**Disconnect** in the same popover closes the connection. You can also connect and disconnect from [Settings](settings.md) (**MCP Server** under **Terminal AI**).

The copied prompt looks like this:

```
Connect this agent to the Pixmeter browser extension (requires Node 18 or newer).
1) Run this once in a terminal: `npx -y @pixmeter/mcp-server@^3.3.0 pair <token>`
2) Add an MCP server (stdio transport, no environment variables needed) with the command
`npx -y @pixmeter/mcp-server@^3.3.0 --extension-id bkgdfebicmlicjnkgbemlidlnpbnaofh` 3) Call its ping tool to verify the connection.
```

The server needs two things:

- the token, saved once with `pair`. Every Pixmeter MCP server on the machine reads it from `~/.pixmeter/mcp-token` at each connection, so the agent's configuration never holds it. (`PIXMETER_MCP_TOKEN` in the configuration still works.)
- `--extension-id`: the Pixmeter extension ID, `bkgdfebicmlicjnkgbemlidlnpbnaofh` for both the store version and unpacked builds.

If Pixmeter gets a new token (reinstalled, another browser profile), the popover shows only the `pair` command: run it in a terminal and Pixmeter reconnects within seconds, with no agent restart.

## Configuration examples

### Claude Code (`.mcp.json`)

With a local build:

```json
{
  "mcpServers": {
    "Pixmeter": {
      "command": "node",
      "args": [
        "/path/to/ruler/packages/mcp-server/dist/cli.js",
        "--extension-id",
        "bkgdfebicmlicjnkgbemlidlnpbnaofh"
      ]
    }
  }
}
```

### Other clients

Any MCP client that can start a stdio server works. Give it:

- command: `node`
- arguments: `/path/to/ruler/packages/mcp-server/dist/cli.js --extension-id bkgdfebicmlicjnkgbemlidlnpbnaofh`
- the token: run `npx -y @pixmeter/mcp-server@^3.3.0 pair <token>` once

After adding it, ask the agent to call the `ping` tool to check the connection.

## Security model

- **Opt-in**: the extension opens no connection until you press **Connect**. **Disconnect** closes it at once.
- **Local only**: the server listens on `127.0.0.1` only.
- **Origin check**: the server accepts only connections from the Pixmeter extension's origin, which a web page cannot fake.
- **Pairing token**: a random 43-character token, stored only on this device, proves to the extension that it talks to your server. Neither side logs it.
- **Tab scope**: the agent only sees tabs where you turned Pixmeter on. It cannot turn Pixmeter on in other tabs.

## Edits made by the agent

Agent edits go through the same path as yours: they appear in the side panel's **Changes** list and are saved per site. Markup, text and class edits join the undo history (`Ctrl+Z`); CSS edits are reverted from the **Changes** list or with `revert_css_change` / `revert_all_edits`.

## Command reference

The server offers one tool per command, plus `ping`. Every command except `list_tabs` and `fetch_stylesheet` takes a `tabId` from `list_tabs`. In responsive mode, element and edit commands accept an optional `viewportId` to target a frame.

| Command                     | What it does                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| `list_tabs`                 | Lists the tabs where Pixmeter is on                                                           |
| `focus_tab`                 | Brings a Pixmeter tab to the front                                                            |
| `fetch_stylesheet`          | Downloads a public stylesheet by URL (needs access to all sites)                              |
| `get_page_info`             | URL, title, language, meta, H1, viewport, page size, scroll and pixel ratio                   |
| `get_selected_element`      | Summary of the element you selected                                                           |
| `get_element_details`       | Details of one element                                                                        |
| `get_elements_details`      | Details of up to 50 elements                                                                  |
| `get_element_outline`       | Tree outline of an element or the page                                                        |
| `query_selector`            | Finds elements by CSS selector                                                                |
| `get_element_matched_rules` | CSS rules matching an element, plus its inline style                                          |
| `get_breakpoints`           | The page's media query breakpoints                                                            |
| `get_seo_issues`            | SEO issues of the page                                                                        |
| `get_meta_tags`             | Meta tags of the page                                                                         |
| `get_page_weight`           | Transferred size by resource type                                                             |
| `get_css_custom_properties` | CSS variables of the page                                                                     |
| `detect_technologies`       | Frameworks and libraries detected                                                             |
| `get_typography`            | Typography of an element                                                                      |
| `get_colors`                | Colors of an element                                                                          |
| `get_assets`                | Images and SVGs in an element                                                                 |
| `get_layout`                | Flex or grid layout of an element                                                             |
| `get_tailwind`              | Tailwind classes for an element's CSS                                                         |
| `calculate_specificity`     | Specificity of a selector                                                                     |
| `force_element_state`       | Forces a pseudo-class (`:hover` … `:visited`) or clears it                                    |
| `get_a11y_issues`           | Accessibility (contrast) issues, grouped                                                      |
| `enter_responsive_mode`     | Turns responsive mode on                                                                      |
| `exit_responsive_mode`      | Turns responsive mode off                                                                     |
| `get_viewport`              | Current viewport(s)                                                                           |
| `set_viewport`              | Sets a frame's width and height                                                               |
| `set_viewports`             | Replaces the frames (1 to 20)                                                                 |
| `add_viewport`              | Adds a frame                                                                                  |
| `remove_viewport`           | Removes a frame                                                                               |
| `set_zoom`                  | Sets the responsive zoom (0.25 to 2)                                                          |
| `set_breakpoints_mode`      | Turns breakpoint frames on or off                                                             |
| `get_my_edits`              | All edits on the page (rule and markup changes)                                               |
| `set_text_content`          | Replaces an element's text                                                                    |
| `set_inner_html`            | Replaces an element's HTML (sanitized)                                                        |
| `insert_html`               | Inserts HTML before, after, or inside an element (sanitized)                                  |
| `select_element`            | Selects an element in the inspector                                                           |
| `get_screenshot`            | Screenshot of the tab, one element or one area, with padding, 2×/4× zoom and optional overlay |
| `apply_styles`              | Sets CSS on a matched rule or on the element's inline style                                   |
| `add_rule`                  | Adds a CSS rule                                                                               |
| `set_rule_selector`         | Changes a rule's selector                                                                     |
| `revert_css_change`         | Reverts one CSS change                                                                        |
| `revert_all_edits`          | Reverts every edit and clears the edits saved for the site                                    |
| `set_element_classes`       | Sets an element's classes                                                                     |
| `delete_element`            | Deletes an element                                                                            |
| `duplicate_element`         | Duplicates an element                                                                         |
| `draw_annotations`          | Draws measuring arrows, element frames and labels in an overlay (the page is not changed)     |
| `clear_annotations`         | Removes that overlay                                                                          |
| `compare_screenshot`        | Compares the page with an earlier capture or a mockup file: percent and diff image            |
| `get_box_model`             | Margin, border, padding and content of an element in one call                                 |
| `measure_spacing`           | All gaps and insets between an element's children in one call                                 |
| `measure_point_to_point`    | Distance between two arbitrary points                                                         |
| `check_spacing_scale`       | Lists margins, paddings and gaps that are off your spacing scale                              |
| `find_by_text`              | Finds elements by their text, alt, aria-label or placeholder                                  |
| `scroll_into_view`          | Scrolls an element into view                                                                  |
| `wait_for`                  | Waits for a selector, or for the page to settle                                               |
| `get_computed_styles`       | Chosen CSS properties for many elements in one call, or of their `::before` / `::after`       |
| `measure_alignment`         | Whether elements line up (edges, centres) and by how many px they miss                        |
| `compare_styles`            | Only the computed CSS that differs between two elements, also across two tabs                 |
| `get_element_at_point`      | The element (and the stack) at a point of the viewport                                        |
| `check_text_overflow`       | Text that is clipped, shortened or runs out of its box                                        |
| `hover_element`             | Hovers an element: pointer events plus forced `:hover` CSS                                    |
| `screenshot_at_breakpoints` | One screenshot of the page at several widths side by side                                     |
| `open_tab`                  | Opens a page in a new tab and turns Pixmeter on there                                         |
| `drag_element`              | Drags an element to another element or point                                                  |
| `close_capture`             | Closes the user's capture editor when it blocks a screenshot                                  |
| `measure_children`          | An element's layout and each direct child's size, spacing and styles in one call              |
| `get_overlay`               | The design images in the Overlay tool, with their position and size                           |
| `set_overlay`               | Put a mockup over the page at 1 design px = 1 CSS px, or move an overlay image                |
| `compare_overlay`           | Compare the page with the overlay: the differing regions, their element, shift and colours    |

The full payload of each command is in `docs/mcp-protocol.md` in the repository.

## Several agents at once

You can run several agents (for example several Claude sessions) against the same browser. The first server starts the connection to Pixmeter and the others join it by themselves; nothing to configure. Each tab is used by one agent at a time: an agent that finds its tab in use opens a new one with `open_tab`, which needs **Let the agent turn Pixmeter on** in the settings. `list_tabs` shows which tabs are yours (`owner`).

## Troubleshooting

- **Stays on Waiting for agent**: the server is not running. Check that the agent started it (its MCP list or logs), that the path to `cli.js` is right and that Node 18+ is installed.
- **The server exits at once**: port 47347 is held by something that is not a compatible Pixmeter hub (for example an older `@pixmeter/mcp-server`; current copies join each other by themselves), the token is missing or malformed, or `--extension-id` is missing. The server prints the reason.
- **A stuck or old hub**: a newer server takes over from an older hub by itself, and a hub that no longer answers is ended by the next server that starts. To free port 47347 by hand, run `npx @pixmeter/mcp-server stop`.
- **The connection is refused (bad token)**: Pixmeter's token changed. Run the `pair` command the popover shows; it retries every few seconds and connects on its own. If it still fails, the running server is older than 3.3.0: restart the agent's Pixmeter MCP server. A wrong extension ID needs the configuration fixed.
- **MCP out of date**: the server is older than the extension expects. Rebuild it or restart your agent so it starts the new version.
- **"Pixmeter is not active on this tab."**: turn Pixmeter on in that tab; the agent only reaches tabs where it is on.
