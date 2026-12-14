/**
 * MCP tool definitions: one tool per protocol command. The JSON Schemas describe what
 * `validateCall` (protocol.gen.ts, copied from the extension) accepts; the server still runs
 * `validateCall` before sending, so the validator stays the authority.
 */
import {
  ALIGN_TOLERANCE_MAX,
  ANNOTATION_TYPES,
  INSERT_POSITIONS,
  LIMITS,
  MCP_STATES,
  MCP_TYPES,
  PSEUDO_ELEMENTS,
  SCROLL_BLOCKS,
  TABLESS_TYPES,
  WAIT_STATES,
  type McpType,
} from './protocol.gen.ts';

type Schema = Record<string, unknown>;
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, Schema>; required?: string[] };
}

const int = (description: string): Schema => ({ type: 'integer', description });
const str = (maxLength: number, description: string, minLength = 0): Schema => ({
  type: 'string',
  maxLength,
  ...(minLength ? { minLength } : {}),
  description,
});
const ELEMENT_ID_PATTERN = '^v-[a-z0-9]{1,16}$';
const elementIdS = (description = 'Element id like "v-abc123", from a previous result.') => ({
  type: 'string',
  pattern: ELEMENT_ID_PATTERN,
  description,
});
const tabId = int('Tab id from list_tabs (only tabs where Pixmeter is on).');
const viewportId = int(
  'Responsive mode: run in this viewport frame instead of the one holding the selection.',
);
const limit: Schema = {
  type: 'integer',
  minimum: LIMITS.limitMin,
  maximum: LIMITS.limitMax,
  default: LIMITS.limitDefault,
  description: `Max results (clamped ${LIMITS.limitMin}-${LIMITS.limitMax}).`,
};
const styles: Schema = {
  type: 'object',
  maxProperties: LIMITS.styles,
  additionalProperties: { type: ['string', 'number'], maxLength: LIMITS.styleValue },
  description: 'CSS property → value, e.g. {"color": "red", "--gap": "8px"}.',
};
const ruleRef: Schema = {
  type: 'object',
  description: 'ruleRef exactly as returned by get_element_matched_rules; pass it back unchanged.',
  properties: {
    stylesheet: { type: 'string', maxLength: LIMITS.url },
    selector: { type: 'string', maxLength: LIMITS.selector },
    wrappers: {
      type: 'array',
      maxItems: LIMITS.wrappers,
      items: { type: 'string', maxLength: LIMITS.selector },
    },
    occ: { type: 'integer', minimum: 0 },
    scopeAddress: { type: ['string', 'null'], maxLength: 4 * LIMITS.selector },
  },
  required: ['stylesheet', 'selector', 'wrappers', 'occ', 'scopeAddress'],
};
const selector = str(LIMITS.selector, 'CSS selector.', 1);
const pseudoS = (description: string): Schema => ({
  type: 'string',
  enum: [...PSEUDO_ELEMENTS],
  description,
});
const num = (description: string): Schema => ({ type: 'number', description });
const point = (description: string): Schema => ({
  type: 'object',
  description,
  properties: { x: num('Viewport x, CSS px.'), y: num('Viewport y, CSS px.') },
  required: ['x', 'y'],
});
const rectS = (description: string): Schema => ({
  type: 'object',
  description,
  properties: {
    x: num('Left, viewport CSS px.'),
    y: num('Top, viewport CSS px.'),
    width: num('Width, CSS px.'),
    height: num('Height, CSS px.'),
  },
  required: ['x', 'y', 'width', 'height'],
});
const colorS: Schema = {
  type: 'string',
  maxLength: 40,
  description: 'CSS colour, e.g. "#ff3b30" or "rgb(10 20 30)". Optional.',
};
const labelS: Schema = { type: 'string', maxLength: LIMITS.label, description: 'Optional text.' };
/** The region / zoom / overlay options shared by get_screenshot and compare_screenshot. */
const shotProps: Record<string, Schema> = {
  elementId: elementIdS(
    'Capture just this element (scrolled into view first; stitched if taller than the screen).',
  ),
  rect: rectS(
    'Capture just this area, in viewport CSS px (as in measure_* results). Not with elementId.',
  ),
  padding: {
    type: 'number',
    minimum: 0,
    maximum: LIMITS.padding,
    description: 'CSS px of margin around the element or rect (cut at the screen edge).',
  },
  scale: {
    type: 'number',
    minimum: LIMITS.scaleMin,
    maximum: LIMITS.scaleMax,
    description:
      'Zoom of the output over the captured pixels, e.g. 2 or 4 (pixels stay crisp, nothing is smoothed). Longest side is capped at 4000 px.',
  },
  annotations: {
    type: 'boolean',
    description: 'Keep the draw_annotations overlay in the shot (default: it is hidden).',
  },
};
const annotationS: Schema = {
  type: 'object',
  description:
    'One shape. type "box": frame an element (elementId) or area (rect) with optional label. ' +
    'type "distance": measure between elements (elementId + optional toElementId, default the parent: draws the gaps or insets with px labels) or between two points (from + to). ' +
    'type "arrow": from → to with optional label. type "label": text at a point (at) or at an element\'s top-left (elementId).',
  properties: {
    type: { type: 'string', enum: [...ANNOTATION_TYPES] },
    elementId: elementIdS(),
    toElementId: elementIdS('distance: the other element; omit to use the parent.'),
    rect: rectS('box: the area.'),
    from: point('distance / arrow: start.'),
    to: point('distance / arrow: end.'),
    at: point('label: where.'),
    text: str(LIMITS.label, 'label: the text.', 1),
    label: labelS,
    color: colorS,
  },
  required: ['type'],
};
const wrappers: Schema = {
  type: 'array',
  maxItems: LIMITS.wrappers,
  items: { type: 'string', maxLength: LIMITS.selector },
  description: 'At-rule preludes, outermost first, e.g. ["@media (min-width: 768px)"].',
};

/** [description, extra properties, extra required] per command; tabId is added below. */
type Spec = [string, Record<string, Schema>?, string[]?];
const EL: Spec[1] = { elementId: elementIdS(), viewportId };
const SPECS: Record<McpType, Spec> = {
  list_tabs: [
    'List tabs: {tabs: [{tabId, title, url, active, enabled}], canEnable}. Normally only tabs where the user turned Pixmeter on; ' +
      'with canEnable true every web-page tab is listed and you can turn Pixmeter on yourself (enable_tab, or any command does it).',
  ],
  focus_tab: ['Bring a Pixmeter tab to the front.'],
  get_page_info: [
    'Page summary: url, title, lang, meta, h1, viewport, page size, scroll, devicePixelRatio.',
  ],
  get_selected_element: [
    "Summary of the element the user selected in Pixmeter's inspector.",
    { viewportId },
  ],
  get_element_details: ['Full details of one element.', EL, ['elementId']],
  get_elements_details: [
    'Details of several elements: {results, notFound}.',
    {
      elementIds: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.elementIds,
        items: { type: 'string', pattern: ELEMENT_ID_PATTERN },
      },
      viewportId,
    },
    ['elementIds'],
  ],
  get_element_outline: [
    'DOM outline below an element (default: body).',
    {
      elementId: elementIdS('Root element id (optional).'),
      maxDepth: { type: 'integer', minimum: 1, maximum: LIMITS.outlineDepth },
      maxChildren: { type: 'integer', minimum: 1, maximum: LIMITS.outlineChildren },
      viewportId,
    },
  ],
  query_selector: [
    'Find elements by CSS selector; returns element ids.',
    { selector, limit, rootId: elementIdS('Search inside this element (optional).'), viewportId },
    ['selector'],
  ],
  get_element_matched_rules: [
    'CSS rules matching an element (≤ 60 by score), with ruleRef for editing, and its inline style. ' +
      'Stylesheets from another origin (a CDN) are fetched so their rules are included; any still unreadable are listed. Rules for ::before / ::after carry pseudoElement.',
    EL,
    ['elementId'],
  ],
  get_breakpoints: ["The page's media-query breakpoints."],
  get_seo_issues: ['SEO issues of the page.'],
  get_meta_tags: ['Meta tags of the page.'],
  get_page_weight: ['Resource sizes of the page.'],
  get_css_custom_properties: ['CSS custom properties (variables) defined by the page.'],
  get_typography: ['Typography of an element.', EL, ['elementId']],
  calculate_specificity: ['Specificity of a CSS selector.', { selector }, ['selector']],
  get_colors: ['Colors used in an element.', EL, ['elementId']],
  get_assets: ['Images and other assets inside an element.', EL, ['elementId']],
  get_layout: ['Box model / flex / grid layout of an element.', EL, ['elementId']],
  force_element_state: [
    'Force a pseudo-class state on an element (null clears it).',
    {
      ...EL,
      state: { type: ['string', 'null'], enum: [...MCP_STATES, null] },
    },
    ['elementId'],
  ],
  detect_technologies: ['Frameworks and libraries detected on the page.'],
  get_a11y_issues: ['Accessibility issues, warnings first, lowest contrast first.', { limit }],
  get_tailwind: ['Tailwind classes for an element.', EL, ['elementId']],
  fetch_stylesheet: [
    'Fetch a public http(s) stylesheet (needs the optional all-sites grant in Pixmeter).',
    { url: str(LIMITS.url, 'Stylesheet URL.', 1) },
    ['url'],
  ],
  enter_responsive_mode: ['Enter responsive mode (several viewports side by side).'],
  exit_responsive_mode: ['Exit responsive mode.'],
  set_viewport: [
    'Resize a viewport (clamped to at least 200×300).',
    {
      width: { type: 'number', exclusiveMinimum: 0 },
      height: { type: 'number', exclusiveMinimum: 0 },
      viewportId,
    },
    ['width', 'height'],
  ],
  get_viewport: ['Current viewport(s).'],
  set_viewports: [
    'Replace the responsive viewport set.',
    {
      viewports: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.viewports,
        items: {
          type: 'object',
          properties: {
            width: { type: 'number', exclusiveMinimum: 0 },
            height: { type: 'number', exclusiveMinimum: 0 },
            name: { type: 'string', maxLength: LIMITS.name },
          },
          required: ['width', 'height'],
        },
      },
    },
    ['viewports'],
  ],
  add_viewport: [
    'Add a responsive viewport.',
    {
      width: { type: 'number', exclusiveMinimum: 0 },
      height: { type: 'number', exclusiveMinimum: 0 },
      name: { type: 'string', maxLength: LIMITS.name },
    },
  ],
  remove_viewport: ['Remove a responsive viewport.', { viewportId }, ['viewportId']],
  set_zoom: ['Zoom of responsive mode (clamped 0.25–2).', { zoom: { type: 'number' } }, ['zoom']],
  set_breakpoints_mode: [
    "Show the page's own breakpoints as viewports.",
    { enabled: { type: 'boolean' } },
    ['enabled'],
  ],
  get_my_edits: ['Edits made so far: {edits, ruleChanges, htmlChanges}.'],
  set_text_content: [
    'Replace the text of an element.',
    { ...EL, text: str(LIMITS.text, 'New text.') },
    ['elementId', 'text'],
  ],
  set_inner_html: [
    'Replace the inner HTML of an element (sanitized in the page).',
    { ...EL, html: str(LIMITS.html, 'HTML.') },
    ['elementId', 'html'],
  ],
  insert_html: [
    'Insert HTML next to / inside an element (sanitized).',
    {
      ...EL,
      html: str(LIMITS.html, 'HTML.', 1),
      position: { type: 'string', enum: [...INSERT_POSITIONS] },
    },
    ['elementId', 'html', 'position'],
  ],
  select_element: ["Select an element in Pixmeter's inspector.", EL, ['elementId']],
  get_screenshot: [
    'Screenshot of the visible tab as an image. Plain: the whole visible tab (longest side ≤ 2000 px). ' +
      'With elementId or rect: just that element or area, optionally with padding (CSS px around it) and scale (zoom 2×, 4×); ' +
      'annotations: true keeps the draw_annotations overlay in the shot. The result has a captureId for compare_screenshot. ' +
      'Images are PNG, or JPEG / shrunk when a PNG would not fit the connection limit (the result says so). ' +
      'The browser can only capture the tab on screen, so a background tab is brought to the front first.',
    shotProps,
  ],
  apply_styles: [
    'Set CSS: with ruleRef edits that rule, else the inline style of elementId. Joins undo and is saved per site.',
    {
      elementId: elementIdS(),
      ruleRef,
      styles,
      state: { type: 'string', maxLength: 100, description: 'e.g. ":hover"' },
      media: { type: 'string', maxLength: LIMITS.selector, description: 'Media query prelude.' },
      pseudo: { type: 'string', maxLength: 100, description: 'e.g. "::before"' },
      viewportId,
    },
    ['styles'],
  ],
  add_rule: [
    'Add a new CSS rule.',
    { selector, wrappers, styles, elementId: elementIdS(), viewportId },
    ['selector'],
  ],
  set_rule_selector: [
    'Change the selector of a rule.',
    { ruleRef, selector, viewportId },
    ['ruleRef', 'selector'],
  ],
  revert_css_change: [
    'Revert one change (a recordId from get_my_edits).',
    { changeId: str(200, 'recordId from get_my_edits.', 1) },
    ['changeId'],
  ],
  revert_all_edits: ['Revert every edit; also clears the edits saved for the site.'],
  set_element_classes: [
    'Replace the class attribute of an element.',
    { ...EL, classes: str(LIMITS.classes, 'Space-separated classes.') },
    ['elementId', 'classes'],
  ],
  delete_element: ['Delete an element.', EL, ['elementId']],
  duplicate_element: ['Duplicate an element.', EL, ['elementId']],
  enable_tab: [
    'Turn Pixmeter on in a tab (shows its dock to the user). Only works when list_tabs says canEnable; otherwise ask the user to click the Pixmeter icon.',
  ],
  click_element: [
    'Click an element like a user: scrolls it into view, checks nothing covers it, then fires pointer/mouse/click events. ' +
      'Links navigate, buttons and checkboxes act. After a navigation, call list_tabs again. Events are synthetic (isTrusted false).',
    { ...EL, double: { type: 'boolean', description: 'Double-click.' } },
    ['elementId'],
  ],
  measure_distance: [
    'Distance in CSS px between two elements (what the Pixmeter Distance tool draws): gaps when apart, ' +
      'insets from each edge when one is inside the other. Without toElementId, measures against the parent.',
    { ...EL, toElementId: elementIdS('The other element; omit to use the parent.') },
    ['elementId'],
  ],
  check_contrast: [
    "WCAG contrast of an element's text against the background actually painted under it: ratio, level (AAA/AA/fail), " +
      'large-text rule, and a suggested text colour when it fails.',
    EL,
    ['elementId'],
  ],
  type_text: [
    'Type into an input, textarea, contenteditable or <select> (option value or label). Fires key/input/change events so frameworks see it.',
    {
      ...EL,
      text: str(LIMITS.text, 'Text to type.'),
      clear: {
        type: 'boolean',
        default: true,
        description: 'Replace the current value (default) instead of appending.',
      },
      submit: {
        type: 'boolean',
        default: false,
        description: 'Press Enter afterwards (submits a form).',
      },
    },
    ['elementId', 'text'],
  ],
  press_key: [
    'Press a key on the focused element (or on elementId, focused first): one character or a name like Enter, Escape, Tab, ArrowDown.',
    {
      key: str(LIMITS.key, 'Key, e.g. "Enter", "Escape", "a".', 1),
      elementId: elementIdS(),
      shift: { type: 'boolean' },
      ctrl: { type: 'boolean' },
      alt: { type: 'boolean' },
      meta: { type: 'boolean' },
      viewportId,
    },
    ['key'],
  ],
  scroll_page: [
    'Scroll: elementId brings that element to the middle of the screen; to "top"/"bottom"; or deltaX/deltaY in px. Returns the new scroll position.',
    {
      elementId: elementIdS(),
      to: { type: 'string', enum: ['top', 'bottom'] },
      deltaX: { type: 'number' },
      deltaY: { type: 'number' },
      viewportId,
    },
  ],
  draw_annotations: [
    'Draw an overlay on the page: measuring arrows with px labels, element frames, arrows and text labels. ' +
      'It lives in its own layer and changes nothing in the page. Coordinates are viewport CSS px. ' +
      'Shapes tied to an element follow it on scroll. See it with get_screenshot annotations: true; remove it with clear_annotations. ' +
      'Replaces the previous overlay unless replace is false.',
    {
      annotations: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.annotations,
        items: annotationS,
      },
      replace: {
        type: 'boolean',
        default: true,
        description: 'Replace the current overlay (default) instead of adding to it.',
      },
    },
    ['annotations'],
  ],
  clear_annotations: ['Remove the draw_annotations overlay.'],
  compare_screenshot: [
    'Compare the page (same options as get_screenshot) with a reference image: an earlier capture (referenceCaptureId from a ' +
      'previous get_screenshot / compare_screenshot) or a mockup file (referencePath, a PNG/JPEG/WebP under 600 KB). ' +
      'Returns diffPercent, differentPixels, the bounds of the difference and a diff image (differences in red). ' +
      'The reference is resized to the capture; aspectMismatch warns when the shapes differ.',
    {
      ...shotProps,
      referenceCaptureId: str(
        LIMITS.captureId,
        'captureId of an earlier capture (the last 6 are kept).',
      ),
      referencePath: str(4096, 'Local path of a mockup image (PNG, JPEG or WebP, under 600 KB).'),
      threshold: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        default: 0.1,
        description: 'Per-pixel colour tolerance (0 strict – 1 lax).',
      },
      tolerancePercent: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        default: 0,
        description: 'Differences up to this percent still count as a match.',
      },
      diffImage: { type: 'boolean', default: true, description: 'Return the diff image.' },
    },
  ],
  get_box_model: [
    'Margin, border, padding and content of an element in one call: each side in px, and the four boxes (x, y, width, height) in viewport coordinates.',
    EL,
    ['elementId'],
  ],
  measure_spacing: [
    'Every spacing between the direct children of an element in one call: the gap between each neighbouring pair, the distinct gap values with counts, ' +
      "the children's inset from the container's edges, and the container's padding / gap CSS. Out-of-flow children are left out.",
    { ...EL, limit },
    ['elementId'],
  ],
  measure_point_to_point: [
    'Distance between two arbitrary points (viewport CSS px, no element needed): dx, dy, length, angle, and the same points in page coordinates.',
    { from: point('Start point.'), to: point('End point.') },
    ['from', 'to'],
  ],
  check_spacing_scale: [
    "Find margin, padding and gap values that are not on the design's spacing scale (a base grid like 4 px, or a token list). " +
      'Scans an element and its descendants (default: the page), groups off-scale values with counts and example elements, and gives the nearest scale value.',
    {
      elementId: elementIdS('Root of the scan (default: the whole page).'),
      base: {
        type: 'number',
        exclusiveMinimum: 0,
        default: 4,
        description: 'On-scale values are multiples of this many px (default 4). Not with values.',
      },
      values: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.scaleValues,
        items: { type: 'number', minimum: 0 },
        description: 'Or an explicit list of allowed px values (design tokens).',
      },
      tolerance: {
        type: 'number',
        minimum: 0,
        maximum: 4,
        default: 0.05,
        description: 'px of rounding slack (default 0.05).',
      },
      limit,
      viewportId,
    },
  ],
  find_by_text: [
    'Find elements by what they show: their own text, or alt / aria-label / title / placeholder / button value. Case-insensitive substring by default. ' +
      'Text split across inline children is found too (the innermost element holding it). Returns element ids.',
    {
      text: str(LIMITS.findText, 'Text to look for.', 1),
      exact: {
        type: 'boolean',
        default: false,
        description: 'Whole text must equal it (spaces collapsed).',
      },
      caseSensitive: { type: 'boolean', default: false },
      limit,
      rootId: elementIdS('Search inside this element (optional).'),
      visibleOnly: {
        type: 'boolean',
        default: true,
        description:
          'Leave out hidden elements and ones smaller than 2×2 px (screen-reader copies).',
      },
      viewportId,
    },
    ['text'],
  ],
  scroll_into_view: [
    'Scroll an element into view (block: start / center / end / nearest, default center). Returns the scroll position, its rect and whether it is fully on screen.',
    { ...EL, block: { type: 'string', enum: [...SCROLL_BLOCKS], default: 'center' } },
    ['elementId'],
  ],
  wait_for: [
    'Wait before measuring or capturing: for a selector to be attached / visible / hidden / detached, and/or for the page to settle (stable: no DOM change or resize for quietMs, document loaded). ' +
      'With no selector it waits for the page to settle. A timeout is a normal result (found: false, timedOut: true), not an error.',
    {
      selector: str(LIMITS.selector, 'CSS selector to wait for (optional).', 1),
      state: { type: 'string', enum: [...WAIT_STATES], default: 'visible' },
      stable: {
        type: 'boolean',
        description:
          'Also wait for the page to go quiet (default: true when there is no selector).',
      },
      timeoutMs: {
        type: 'integer',
        minimum: 0,
        maximum: LIMITS.waitMax,
        default: LIMITS.waitDefault,
      },
      quietMs: { type: 'integer', minimum: 0, maximum: 5000, default: LIMITS.quietDefault },
      viewportId,
    },
  ],
  get_computed_styles: [
    'Computed CSS values of chosen properties for many elements in one call (up to 50 elements, 50 properties), e.g. font-size, line-height, color, gap. ' +
      'Prefer this to get_element_details when you only need some properties. A missing element gives an error entry, not a failed call. ' +
      'pseudo reads a pseudo-element instead (e.g. "::after" for an underline drawn in CSS); pseudoMissing says it is not drawn.',
    {
      elementIds: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.elementIds,
        items: elementIdS(),
        description: 'Elements to read.',
      },
      properties: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.cssProps,
        items: str(100, 'CSS property, e.g. "font-size" or "--brand".', 1),
        description: 'Properties to read.',
      },
      pseudo: pseudoS('Read this pseudo-element of each element instead of the element.'),
      viewportId,
    },
    ['elementIds', 'properties'],
  ],
  measure_alignment: [
    'Check whether several elements line up: for the left, horizontal centre, right, top, vertical centre and bottom lines it gives the spread, whether they align within tolerance, ' +
      'the median line and how far each off-line element is, plus whether widths and heights match. Use it for rows of cards, columns and centred items.',
    {
      elementIds: {
        type: 'array',
        minItems: 2,
        maxItems: LIMITS.elementIds,
        items: elementIdS(),
        description: 'Two or more elements.',
      },
      tolerance: {
        type: 'number',
        minimum: 0,
        maximum: ALIGN_TOLERANCE_MAX,
        default: 0.5,
        description: 'px of slack that still counts as aligned (default 0.5).',
      },
      viewportId,
    },
    ['elementIds'],
  ],
  compare_styles: [
    'Compare the computed CSS of two elements and return only what differs (property, value of each). Pass properties to compare just those, or ignore to skip some; ' +
      'with neither, every property is compared, and size and position differ whenever the boxes differ. ' +
      'otherTabId compares with an element in another tab (e.g. a reference site against your page; needs properties). pseudo / otherPseudo compare pseudo-elements.',
    {
      ...EL,
      otherElementId: elementIdS('The element to compare with.'),
      properties: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.cssProps,
        items: str(100, 'CSS property.', 1),
        description: 'Compare only these properties.',
      },
      ignore: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.cssProps,
        items: str(100, 'CSS property.', 1),
        description: 'Compare everything except these (not with properties).',
      },
      pseudo: pseudoS(
        'Compare this pseudo-element of the elements (both, unless otherPseudo is set).',
      ),
      otherPseudo: pseudoS('Pseudo-element of the other element, when it differs from pseudo.'),
      otherTabId: int('The other element is in this tab (its id comes from that tab).'),
    },
    ['elementId', 'otherElementId'],
  ],
  get_element_at_point: [
    'The element at a point of the viewport (CSS px, like a mockup coordinate): the topmost element (id, short selector, rect, text, main styles) and the next few elements under it. ' +
      'verbose: true gives full details and the whole stack (long on pages with atomic CSS).',
    {
      x: { type: 'number', description: 'Viewport x in CSS px.' },
      y: { type: 'number', description: 'Viewport y in CSS px.' },
      limit: { ...limit, maximum: 20, default: 20 },
      verbose: { type: 'boolean', default: false, description: 'Full details of every element.' },
      viewportId,
    },
    ['x', 'y'],
  ],
  check_text_overflow: [
    'Find text that is cut off or escapes its box: clipped (overflow hidden), shortened with an ellipsis, limited by line-clamp, or unwrapped text running past its box. ' +
      'Scans an element and its descendants (default: the page); each issue has the hidden px and the element id.',
    {
      elementId: elementIdS('Root of the scan (default: the whole page).'),
      limit,
      viewportId,
    },
  ],
  hover_element: [
    'Hover an element: sends the pointer events a browser sends (mouseover, mouseenter, mousemove) so JS menus and tooltips open, and forces its :hover CSS. ' +
      'Then measure or take a screenshot. Pass hover: false to leave. Sites that check event.isTrusted will not react.',
    { ...EL, hover: { type: 'boolean', default: true, description: 'false leaves the element.' } },
    ['elementId'],
  ],
  screenshot_at_breakpoints: [
    'One screenshot of the page at several widths side by side (default 375, 768 and 1280), each in its own responsive frame, in one image. ' +
      'Turns on responsive mode and leaves it on, so you can then measure each frame with viewportId; call exit_responsive_mode when done.',
    {
      widths: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.breakpointWidths,
        items: { type: 'number', minimum: 200, maximum: 3840 },
        description: 'Frame widths in CSS px, left to right.',
      },
      height: {
        type: 'integer',
        minimum: 300,
        maximum: LIMITS.breakpointHeightMax,
        default: LIMITS.breakpointHeightDefault,
        description: 'Frame height in CSS px.',
      },
    },
  ],
  open_tab: [
    'Open a page in a NEW tab and turn Pixmeter on there; returns its tabId. Use it when the tab you wanted is in use by another agent session ("tab is in use"), ' +
      'or to look at another page. The tab becomes the active tab. Needs "Let the agent turn Pixmeter on" in the Pixmeter settings.',
    { url: str(LIMITS.url, 'http(s) URL to open.', 1) },
    ['url'],
  ],
  drag_element: [
    'Drag an element to another element or to a point: presses on its centre, moves in steps, releases. Works with HTML5 drag and drop (draggable) and with pointer-based sliders, resizers and sortable lists. ' +
      'Events are sent from the page, so a library that checks event.isTrusted ignores them. The end point must be inside the viewport.',
    {
      ...EL,
      toElementId: elementIdS('Drop on the centre of this element.'),
      to: point('Or drop at this viewport point.'),
      steps: {
        type: 'integer',
        minimum: 1,
        maximum: LIMITS.dragStepsMax,
        default: LIMITS.dragStepsDefault,
        description: 'Pointer moves between press and release.',
      },
    },
    ['elementId'],
  ],
  close_capture: [
    "Close the user's Pixmeter capture editor on the tab, when a screenshot says it is open. Returns closed: false when none was open.",
  ],
  measure_children: [
    'Measure an element and its direct children in one call: the parent layout (display, flex / grid direction, gaps, padding, border) and, per child, its rect, offset from the parent content box, ' +
      'the space to the previous child, margin, padding, text and chosen styles (default: display, color, background-color, font-size, font-weight, line-height, border-radius).',
    {
      ...EL,
      properties: {
        type: 'array',
        minItems: 1,
        maxItems: LIMITS.cssProps,
        items: str(100, 'CSS property.', 1),
        description: 'Styles to read per child instead of the default set.',
      },
      limit,
      viewportId,
    },
    ['elementId'],
  ],
  get_overlay: [
    'The design images in the Overlay tool (placed by the user or by set_overlay): index, position on the page, size in CSS px, ' +
      'natural size, scale, opacity and blend mode. Use it to see the mockup the user is comparing against before calling compare_overlay.',
  ],
  set_overlay: [
    'Put a design mockup over the page, or move an existing overlay image (index). referencePath adds a new image (PNG, JPEG or WebP ' +
      'under 600 KB) at the page top-left, at 1 design px = 1 CSS px (a full-width @2x export shows at 50%). captureId adds an earlier ' +
      'get_screenshot (from another tab with captureTabId), placed where it was taken at its CSS size. Place it with x / y (page px) ' +
      "or elementId (that element's top-left). The result has sizes: design and viewport widths and the device pixel ratio.",
    {
      referencePath: str(
        4096,
        'Local path of the mockup image (PNG, JPEG or WebP, under 600 KB). Adds a new overlay image.',
      ),
      captureId: str(
        LIMITS.captureId,
        'Add an earlier capture (get_screenshot) as an overlay image.',
      ),
      captureTabId: int('Tab the capture was taken in (default: this tab).'),
      index: int('Overlay image to change (from get_overlay; default: the selected one).'),
      elementId: elementIdS('Align the image top-left with this element.'),
      x: num('Left edge in page CSS px.'),
      y: num('Top edge in page CSS px.'),
      scale: num(
        'Percent of the natural size, 2–400 (100: 1 image px = 1 CSS px; 50 for @2x exports).',
      ),
      opacity: num('0–100 (default 50).'),
      mode: {
        type: 'string',
        enum: ['normal', 'difference', 'onion'],
        description: 'How the user sees it.',
      },
      visible: { type: 'boolean', description: 'Show or hide the image.' },
    },
  ],
  compare_overlay: [
    "Compare the page with an overlay image pixel by pixel, at the overlay's own place and scale (no stretching). Returns " +
      'diffPercent, sizes (design vs viewport width) and the regions that differ, largest first, each with its viewport rect, the ' +
      'element there, bestShift {x, y, explains} (the move within ±8 px that lines that content up best, and how much of the ' +
      'difference it removes) and colors {page, design}. Data only: decide yourself what to change. Only the part of the design ' +
      'on screen is compared; scroll and call again for the rest.',
    {
      index: int('Overlay image (default: the selected one).'),
      threshold: num('Per-pixel colour tolerance, 0–1 (default 0.1).'),
      minPixels: num('Ignore regions with fewer different pixels (default 16: anti-aliasing).'),
      limit: num('Most regions to return (default 15, max 50).'),
      diffImage: {
        type: 'boolean',
        description: 'Also return an image: the design faded, differences in red (default false).',
      },
    },
  ],
};

const NO_TAB: readonly string[] = TABLESS_TYPES;

export const COMMAND_TOOLS: ToolDef[] = MCP_TYPES.map((name) => {
  const [description, props = {}, req = []] = SPECS[name];
  const needsTab = !NO_TAB.includes(name);
  const properties: Record<string, Schema> = needsTab ? { tabId, ...props } : { ...props };
  const required = needsTab ? ['tabId', ...req] : req;
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}) },
  };
});

export const PING_TOOL: ToolDef = {
  name: 'ping',
  description: 'Check the link to the Pixmeter extension: whether it is connected and its version.',
  inputSchema: { type: 'object', properties: {} },
};
