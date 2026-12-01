# Article-authored workflow diagrams

Article content is the runtime source of truth. Renderer deployment and article publication are separate release steps.

## Data contract

The database article's `content` HTML is the source of truth. A workflow figure contains:

- `<div class="mermaid">` with HTML-escaped Mermaid source.
- `data-workflow` on its enclosing `<figure>` with HTML-escaped, versioned JSON.
- A static caption for the server-rendered fallback.

Use `workflowFigure(source, config)` from `src/lib/articleWorkflow.mjs` to serialize the figure. Do not concatenate unescaped JSON into HTML. `sanitizeArticle` preserves this contract for both project and blog SSR. The frontend contains no project-ID routing or business-specific workflow steps.

### Version 2: component overview with optional playback

New diagrams use structured components and connections. The server serializer generates the escaped Mermaid fallback from the same validated data. The browser uses the same layout generator and decorates the SVG with bounded semantic shapes and Lucide icons; it never infers topology from an article title.

```json
{
  "version": 2,
  "title": "Durable event delivery",
  "summary": "Commit once, then deliver the event asynchronously.",
  "direction": "LR",
  "components": [
    {"id":"DB","kind":"database","label":"PostgreSQL","description":"Source of truth."},
    {"id":"Bus","kind":"stream","label":"Kafka","description":"Durable event delivery."}
  ],
  "connections": [{"from":"DB","to":"Bus","label":"publish"}],
  "paths": [{
    "id":"publish", "label":"Publication flow",
    "steps":[
      {"title":"Commit","description":"Save the authoritative write.","nodes":["DB"]},
      {"title":"Deliver","description":"Publish the committed event.","nodes":["DB","Bus"],"edges":[{"from":"DB","to":"Bus"}]}
    ]
  }]
}
```

- Default view is Overview. Authored step buttons and playback controls are visible immediately, without first choosing a path. Clicking a step or Play starts the selected path (the authored default or first path from Overview). Steps highlight nodes and edges and frame the active part of the diagram. The complete topology remains in the SVG, with Overview restoring the full view.
- `stream` and `queue` default to **horizontal cylinders**, while `database` and `cache` use vertical cylinders. Authors may explicitly choose `rounded`, `cylinder`, `horizontal-cylinder` or `diamond` via `shape`.
- `direction` is `TB` (default) or `LR`. Labels, descriptions, icons, connections and steps are article data. `paths` is optional, but all supplied step references must exist in the topology.
- Clicking or keyboard-activating a component shows its responsibility and adjacent components. Zoom, drag-to-pan and supported browser full screen are shared renderer controls.
- Numbered step buttons support direct jumps without playing the preceding steps. Zoom preserves the current panned center; Fit diagram returns to the complete Overview. Step changes reframe the active chain.
- Mobile toolbar controls have 44px touch targets. Dragging the focused diagram pauses playback and does not accidentally open a component. Reduced-motion preferences disable automatic playback, while manual navigation remains available.
- Reviewed release fixtures are in `docs/content-drafts/article-overviews.json` and `article-workflows.json`. The release script combines the topology and paths; neither file is imported by public pages or used as a runtime content override.

### Version 1 compatibility

```json
{
  "version": 1,
  "title": "Publish content",
  "defaultPath": "publish",
  "paths": [{
    "id": "publish",
    "label": "Publish",
    "steps": [{
      "title": "Commit the transaction",
      "description": "Content and its outbox event are saved atomically.",
      "nodes": ["API", "DB"],
      "edges": [{ "from": "API", "to": "DB" }]
    }]
  }]
}
```

Version 1 supports flowchart/graph node IDs and edges. Sequence diagrams use `messages: [0]` (zero-based message order) instead. Static state diagrams remain supported by Mermaid. HTML Mermaid blocks and Markdown-rendered `pre > code.language-mermaid` blocks use the same renderer, without duplicate mounting. This is an explanatory walkthrough, not a workflow executor or production telemetry.

## Release and local review

Run `npm run dev -- --hostname 127.0.0.1 --port 3177` and open `/admin/workflow-review` for the Platform fixture. `?legacy=1` reproduces the original linked-node diagram; the diagram links exercise the five main sequence flows. This review route requires development mode and a loopback host and client, and returns 404 in production. Public `/work-single/{id}` and `/blog-single/{id}` pages read the configured backend, never the fixture files.

`docs/content-drafts/article-workflows.json` includes two reviewed snapshots, for Content Intelligence and Subscription & Notification. Deploy the renderer before publishing those figures. No schema migration is required.

```sh
# Read-only preflight using the operator's existing gcloud authentication.
node scripts/publish-article-workflows.mjs

# Only after explicit release approval and a verified renderer deployment.
WORKFLOW_RELEASE_CONFIRM=portfolio-notify-prod \
  WORKFLOW_RELEASE_REPORT=/tmp/article-workflow-release.json \
  node scripts/publish-article-workflows.mjs --write
```

The script reads the existing admin credential into memory, validates all source snapshots before writing, and re-reads each article immediately before its update. It changes only the content field, records a new published version, and explicitly sets `notifySubscribers=false` and `audience=NONE`. It verifies the stored figure, unchanged metadata, publication result and resulting indexing jobs. An already published matching snapshot is not published again. Credentials are never written to the report or Git.

The existing admin API does not expose an atomic conditional-write precondition: the script's re-read detects changes before that check, but is not a compare-and-swap guarantee. Do not edit the same articles concurrently during this one-time release. Writes are not blindly retried after an uncertain response; inspect the stored state first. Future articles can use the same validated figure contract without changes to the frontend or this release fixture.

The rich-text editor uses source editing for articles containing `data-workflow` so Quill cannot discard unknown figure metadata. Existing unstructured articles retain the normal editor.

### Platform article repair (2026-12-01)

`platform-workflows.json` is a reviewed release snapshot with six figures: the overview plus publishing, AI, MCP, analytics and notification sequences. The patch validates exact original content and each diagram source; other diagrams and article metadata remain unchanged. Use `node scripts/publish-article-workflows.mjs --platform` for preflight, then add `--write` with the same confirmation/report environment variables above after deploying the renderer. No subscriber notification is emitted.

The linked-node regression came from removing Mermaid's SVG anchors before retaining their transforms. The sanitizer now converts sanitized anchors to groups, retaining geometry and permitting only local fragment navigation through the component's event handler. External links and callbacks remain disabled. Sequence configurations now round-trip through stored JSON with an empty components array. The renderer mounts before the fallback source so a long sequence source cannot push its own lazy-load trigger below the mobile viewport.

## Safety and performance

- Metadata is schema-validated and bounded; broken references yield a static diagram, not invented steps. Node matching includes Mermaid's numeric render suffix, so an ID such as `A` cannot select `A-Worker`.
- Mermaid is pinned to 10.9.8, lazy-loaded within 400px, shared across figures, and rendered serially with strict security. Returned SVG is sanitized; callbacks and foreignObject content are not mounted.
- Changing a step only changes SVG highlight attributes and the viewport, not the graph layout. Playback is opt-in, stops at the end, when the diagram is offscreen, on a hidden tab or with reduced motion, and cleans up its timer. Active-edge dash animation runs only during visible playback. No idle animation loop or additional API call is introduced.
- Diagram rendering failure preserves the source and exposes retry. No forced blank article or whole-page failure.
- Existing media references and architecture-history figures are retained by the article sanitizer. Media hydration and playback remain independent of diagram rendering.

## Verification

`node --test tests/article-workflow*.test.mjs tests/media*.test.mjs tests/public-content.test.mjs tests/architecture-evolution.test.mjs`

Review both articles, default Overview, path and step selection, next/previous/replay, play/pause, theme changes, zoom, mobile overflow, static diagrams and existing media. Verify the deployed commit separately from article publication and public-browser acceptance.

Latest local verification:

- The command above passed all 143 tests, including direct step selection, stable zoom/pan, drag click suppression, exact node matching, Markdown mounting, reduced-motion behavior and preservation of media references.
- `npm run build` completed successfully on the latest-main release checkout, with existing lint warnings. The sandbox could not fetch Google Fonts for build-time optimization.
- The built-in browser verified both draft articles, full Overview bounds, playback through the final step, zoom/pan, component details, full screen and light/dark themes.
- Mobile checks at 320px and 390px found no page overflow or cropped Overview nodes; touch controls measured 44px.
- Local browser checks do not substitute for post-deployment acceptance.

Repair verification: 35 focused tests passed (`article-workflow*.test.mjs`, `diagram-sanitize.test.mjs`, `platform-workflows.test.mjs`), and the expanded media/public-content/architecture suite passed all 147 tests; the standard suite passed 694 tests with one existing skip. Built-in browser checks covered six correctly positioned legacy nodes, initial Overview, direct steps, playback/pause/replay, zoom, both themes, and 320px/390px widths without horizontal overflow. All 33 sequence steps across eight paths bound to real rendered messages, including failure branches. The production build passed, and the compiled review route returned 404 in production mode. No model calls or production visitor submissions were made.
