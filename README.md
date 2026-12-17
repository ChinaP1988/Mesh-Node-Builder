# Mesh Node Watchlist

A standalone, responsive personal dashboard for browsing Chicagoland Mesh CoreScope nodes, maintaining a private watchlist in your browser, and checking daily status and changes.

## Verified Upstream Data Source

- **Source page**: `https://chicagolandmesh.org/corescope/nodes/`
- **Embedded CoreScope app**: `https://corescope.chicagolandmesh.org/#/nodes?embed=1` (embedded via `<iframe id="corescope">` on the MkDocs page)
- **Verified API endpoint**: `GET https://corescope.chicagolandmesh.org/api/nodes?limit=500&offset=<n>`
  - Identified from `https://corescope.chicagolandmesh.org/deployment.js` (`apiBase: ''`), `api-base.js`, `roles.js`, and `nodes.js` (`loadNodes` pagination loop).
  - The CoreScope server clamps `limit` to `500` and returns `has_more: boolean`, so the server paginates until `has_more === false` (safety cap: 10,000).
  - **CORS**: Tested with an `Origin` header — CoreScope does not send `Access-Control-Allow-Origin`, so browser-side requests are blocked by CORS.
- **Read-only server proxy**: `GET /api/nodes` (in `artifacts/api-server/src/routes/nodes.ts` and `artifacts/api-server/src/lib/corescope.ts`):
  - Fetches only publicly accessible data from `corescope.chicagolandmesh.org` (read-only, never writes or modifies upstream).
  - Validates upstream JSON with Zod, applies a 10-second per-page timeout, and caches responses for **90 seconds** (`FORCE_COOLDOWN_MS = 15s` on `?force=true` refreshes) so upstream is never hammered.
  - Computes `active` vs `stale` status using CoreScope's exact `HEALTH_THRESHOLDS` from `roles.js` (repeaters & rooms active within 72h; companions & other roles active within 24h, based on the newest of `last_heard` and `last_seen`).

## What Is Stored Locally

Everything personal stays strictly in your browser's `localStorage` — there is no login, no server-side database, no analytics, and no cross-device sync:

- `mesh-watchlist:items:v1` — your saved watched nodes (`publicKey`, `savedName`, `addedAt`, optional `note`).
- `mesh-watchlist:snapshots:v1` — the previous and latest local observation snapshots for each watched node. Because `/api/nodes` does not include per-node history, change diffs are computed locally between successful refreshes starting from first use in this browser.
- Auto-refresh preference (defaults to **Manual / Off**; optional conservative 5-minute or 15-minute intervals with a visible Pause/Stop control).

### Export / Import JSON Format

```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-17T21:45:00.000Z",
  "source": "chicagolandmesh-corescope",
  "nodes": [
    {
      "publicKey": "132355364a6ec45c1cfbf6ebb6beb4343d4a8adebb27e7093e13e118cb7e36a7",
      "savedName": "Brook Echo2 Repeater",
      "addedAt": "2026-12-17T21:45:00.000Z"
    }
  ]
}
```

Imports are validated strictly and never silently overwrite an existing watchlist — you must choose **Merge with existing** or **Replace existing**.

## Running & Testing in Replit

- **Web preview**: Both managed workflows (`artifacts/api-server: API Server` and `artifacts/mesh-watchlist: web`) run automatically in Replit. Open the preview pane at `/`.
- **Run automated checks**:
  ```bash
  pnpm test
  ```
- **Run full typecheck**:
  ```bash
  pnpm run typecheck
  ```

## Known Limitations

- Watchlist and observation change history live only in `localStorage` on the current browser/device. Use **Export JSON** / **Import JSON** to back up or move your list to another device.
- Change detection begins after your first local observation of a watched node; no historical changes prior to first use can be inferred from `/api/nodes`.
- If `corescope.chicagolandmesh.org` is temporarily unreachable or rate-limits requests, the dashboard retains the last successfully loaded node list on screen and marks it as possibly stale.
