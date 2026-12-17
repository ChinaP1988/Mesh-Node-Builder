import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  computeNodeStatus,
  normalizeCoreScopeNode,
  parseUpstreamNodesPage,
  getCoreScopeNodesCached,
  resetCoreScopeCache,
  UpstreamError,
} from "./corescope.ts";

describe("CoreScope data parsing & normalization", () => {
  const fixedNow = Date.parse("2026-12-17T12:00:00.000Z");

  it("normalizes a full repeater node with CoreScope fields", () => {
    const node = normalizeCoreScopeNode(
      {
        public_key: "132355364a6ec45c1cfbf6ebb6beb4343d4a8adebb27e7093e13e118cb7e36a7",
        name: "Brook Echo2 Repeater",
        role: "repeater",
        last_heard: "2026-12-17T11:30:00Z",
        last_seen: "2026-12-17T11:00:00Z",
        first_seen: "2026-11-02T04:42:10Z",
        advert_count: 360,
        lat: 43.100833,
        lon: -88.127494,
        region_placement: { basis: "zero_hop", regions: ["MKE"] },
        declared_regions: ["ORD"],
        relay_active: true,
        relay_count_1h: 100,
        relay_count_24h: 974,
        last_relayed: "2026-12-17T11:25:00Z",
        hash_size: 3,
        usefulness_grade: "D",
        battery_mv: null,
        temperature_c: null,
        foreign: false,
      },
      fixedNow,
    );

    assert.ok(node);
    assert.equal(node.name, "Brook Echo2 Repeater");
    assert.equal(node.role, "repeater");
    assert.equal(node.status, "active");
    assert.equal(node.effectiveLastHeard, "2026-12-17T11:30:00.000Z");
    assert.equal(node.hashPrefix, "132355");
    assert.equal(node.hasLocation, true);
    assert.deepEqual(node.regions, ["MKE", "ORD"]);
    assert.equal(node.relayCount24h, 974);
  });

  it("handles missing optional fields and (0, 0) coordinates safely", () => {
    const node = normalizeCoreScopeNode(
      {
        public_key: "abcdef0123456789",
        lat: 0,
        lon: 0,
      },
      fixedNow,
    );

    assert.ok(node);
    assert.equal(node.name, "Node ABCDEF01");
    assert.equal(node.role, "unknown");
    assert.equal(node.status, "stale");
    assert.equal(node.hasLocation, false);
    assert.equal(node.lat, null);
    assert.equal(node.lon, null);
    assert.equal(node.hashPrefix, "AB");
    assert.deepEqual(node.regions, []);
  });

  it("applies CoreScope role-specific status thresholds (72h infra, 24h companion)", () => {
    const hoursAgo = (h: number) => new Date(fixedNow - h * 3600 * 1000).toISOString();

    assert.equal(computeNodeStatus("repeater", hoursAgo(71), fixedNow), "active");
    assert.equal(computeNodeStatus("repeater", hoursAgo(73), fixedNow), "stale");
    assert.equal(computeNodeStatus("room", hoursAgo(50), fixedNow), "active");
    assert.equal(computeNodeStatus("companion", hoursAgo(23), fixedNow), "active");
    assert.equal(computeNodeStatus("companion", hoursAgo(25), fixedNow), "stale");
    assert.equal(computeNodeStatus("companion", null, fixedNow), "stale");
  });

  it("skips malformed records without public_key and rejects non-object pages", () => {
    const parsed = parseUpstreamNodesPage(
      {
        nodes: [{ name: "Missing Key" }, { public_key: "aabbccdd11223344", name: "Valid Node" }],
        has_more: false,
      },
      fixedNow,
    );

    assert.equal(parsed.nodes.length, 1);
    assert.equal(parsed.skippedCount, 1);
    assert.equal(parsed.hasMore, false);

    assert.throws(
      () => parseUpstreamNodesPage({ unexpected: true }, fixedNow),
      (err: unknown) => err instanceof UpstreamError && err.code === "UPSTREAM_INVALID_SCHEMA",
    );
  });
});

describe("CoreScope caching & refresh error handling", () => {
  beforeEach(() => {
    resetCoreScopeCache();
  });

  it("serves cached responses within TTL and respects polite force cooldown", async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          nodes: [{ public_key: "1122334455667788", name: `Node-${calls}`, role: "repeater" }],
          has_more: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const t0 = Date.parse("2026-12-17T12:00:00.000Z");
    const first = await getCoreScopeNodesCached({ fetchImpl: mockFetch, nowMs: t0 });
    assert.equal(first.cached, false);
    assert.equal(calls, 1);

    // 5 seconds later: cached even with force=true (within 15s cooldown)
    const second = await getCoreScopeNodesCached({ force: true, fetchImpl: mockFetch, nowMs: t0 + 5_000 });
    assert.equal(second.cached, true);
    assert.equal(calls, 1);

    // 20 seconds later: force=true bypasses cache
    const third = await getCoreScopeNodesCached({ force: true, fetchImpl: mockFetch, nowMs: t0 + 20_000 });
    assert.equal(third.cached, false);
    assert.equal(calls, 2);
  });

  it("surfaces typed UpstreamErrors for HTTP 429, HTTP 500, timeout, and bad JSON", async () => {
    const rateLimitedFetch: typeof fetch = async () =>
      new Response("Too many requests", { status: 429, headers: { "Retry-After": "45" } });
    await assert.rejects(
      () => getCoreScopeNodesCached({ fetchImpl: rateLimitedFetch }),
      (err: unknown) =>
        err instanceof UpstreamError &&
        err.statusCode === 429 &&
        err.code === "UPSTREAM_RATE_LIMITED" &&
        err.retryAfterSec === 45,
    );

    const serverErrFetch: typeof fetch = async () => new Response("Bad gateway", { status: 503 });
    await assert.rejects(
      () => getCoreScopeNodesCached({ fetchImpl: serverErrFetch }),
      (err: unknown) => err instanceof UpstreamError && err.statusCode === 502 && err.code === "UPSTREAM_HTTP_ERROR",
    );

    const badJsonFetch: typeof fetch = async () => new Response("<html>not json</html>", { status: 200 });
    await assert.rejects(
      () => getCoreScopeNodesCached({ fetchImpl: badJsonFetch }),
      (err: unknown) => err instanceof UpstreamError && err.statusCode === 502 && err.code === "UPSTREAM_INVALID_JSON",
    );

    const timeoutFetch: typeof fetch = async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    };
    await assert.rejects(
      () => getCoreScopeNodesCached({ fetchImpl: timeoutFetch }),
      (err: unknown) => err instanceof UpstreamError && err.statusCode === 504 && err.code === "UPSTREAM_TIMEOUT",
    );
  });
});
