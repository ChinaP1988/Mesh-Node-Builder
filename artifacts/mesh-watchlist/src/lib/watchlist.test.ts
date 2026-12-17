import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  addToWatchlist,
  removeFromWatchlist,
  loadWatchlist,
  saveWatchlist,
  recordObservationAndDiff,
  buildExportPayload,
  parseAndValidateImportJson,
  mergeWatchlists,
} from "./watchlist.ts";
import { filterAndSortNodes, DEFAULT_FILTERS } from "./nodeFilters.ts";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const sampleRepeater = {
  publicKey: "132355364a6ec45c1cfbf6ebb6beb4343d4a8adebb27e7093e13e118cb7e36a7",
  name: "Brook Echo2 Repeater",
  role: "repeater" as const,
  status: "active" as const,
  lastHeard: "2026-12-17T21:41:12.000Z",
  lastSeen: "2026-12-17T21:41:12.000Z",
  effectiveLastHeard: "2026-12-17T21:41:12.000Z",
  firstSeen: "2026-11-02T04:42:10.000Z",
  advertCount: 360,
  lat: 43.100833,
  lon: -88.127494,
  hasLocation: true,
  regions: ["MKE"],
  regionBasis: "zero_hop",
  relayActive: true,
  relayCount1h: 100,
  relayCount24h: 974,
  lastRelayed: "2026-12-17T21:36:44.000Z",
  hashSize: 3,
  hashPrefix: "132355",
  usefulnessGrade: "D",
  batteryMv: null,
  temperatureC: null,
  foreign: false,
};

const sampleCompanion = {
  ...sampleRepeater,
  publicKey: "3e7c718c8c10765aea2a5bf14289fe61c4158727966dbfea1b57e8964382b23c",
  name: "Orange And Black",
  role: "companion" as const,
  status: "stale" as const,
  effectiveLastHeard: "2026-12-15T10:00:00.000Z",
  advertCount: 160,
  relayCount24h: 0,
  regions: ["PIA"],
  hasLocation: false,
  lat: null,
  lon: null,
  hashPrefix: "3E7C71",
};

describe("Watchlist add/remove and localStorage persistence", () => {
  it("adds, deduplicates, persists, reloads, and removes watched nodes", () => {
    const storage = createMemoryStorage();
    let list = loadWatchlist(storage);
    assert.deepEqual(list, []);

    list = addToWatchlist(list, sampleRepeater, "2026-12-17T12:00:00.000Z");
    list = addToWatchlist(list, sampleRepeater, "2026-12-17T12:05:00.000Z"); // duplicate ignored
    list = addToWatchlist(list, sampleCompanion, "2026-12-17T12:10:00.000Z");
    assert.equal(list.length, 2);

    saveWatchlist(list, storage);
    const reloaded = loadWatchlist(storage);
    assert.equal(reloaded.length, 2);
    assert.equal(reloaded[0].publicKey, sampleRepeater.publicKey);
    assert.equal(reloaded[1].savedName, "Orange And Black");

    const afterRemove = removeFromWatchlist(reloaded, sampleRepeater.publicKey);
    saveWatchlist(afterRemove, storage);
    const reloadedAfterRemove = loadWatchlist(storage);
    assert.equal(reloadedAfterRemove.length, 1);
    assert.equal(reloadedAfterRemove[0].publicKey, sampleCompanion.publicKey);
  });
});

describe("Local snapshot diffing", () => {
  it("records baseline on first observation and only reports real field changes afterward", () => {
    const watchedKeys = [sampleRepeater.publicKey];

    // First observation -> baseline only
    const first = recordObservationAndDiff(
      watchedKeys,
      [sampleRepeater],
      {},
      "2026-12-17T21:45:00.000Z",
    );
    assert.equal(first.diffs[sampleRepeater.publicKey].length, 1);
    assert.equal(first.diffs[sampleRepeater.publicKey][0].kind, "baseline");

    // Second observation with real changes
    const updatedNode = {
      ...sampleRepeater,
      status: "stale" as const,
      advertCount: 365,
      relayCount24h: 1000,
    };
    const second = recordObservationAndDiff(
      watchedKeys,
      [updatedNode],
      first.nextSnapshots,
      "2026-12-18T09:00:00.000Z",
    );
    const kinds = second.diffs[sampleRepeater.publicKey].map((d) => d.kind);
    assert.ok(kinds.includes("status"));
    assert.ok(kinds.includes("adverts"));
    assert.ok(kinds.includes("relays24h"));

    // Third observation where node disappears from upstream list
    const third = recordObservationAndDiff(
      watchedKeys,
      [],
      second.nextSnapshots,
      "2026-12-19T09:00:00.000Z",
    );
    assert.deepEqual(
      third.diffs[sampleRepeater.publicKey].map((d) => d.kind),
      ["missing"],
    );
  });
});

describe("Export/Import JSON validation and merge/replace", () => {
  it("exports and round-trips a valid watchlist JSON payload", () => {
    const items = addToWatchlist([], sampleRepeater, "2026-12-17T12:00:00.000Z");
    const payload = buildExportPayload(items, "2026-12-17T12:30:00.000Z");
    const json = JSON.stringify(payload, null, 2);

    const validated = parseAndValidateImportJson(json);
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.data.schemaVersion, 1);
      assert.equal(validated.data.nodes.length, 1);
      assert.equal(validated.data.nodes[0].publicKey, sampleRepeater.publicKey);
    }
  });

  it("rejects malformed JSON, unsupported schemaVersion, and invalid publicKey", () => {
    assert.equal(parseAndValidateImportJson("").ok, false);
    assert.equal(parseAndValidateImportJson("{not json").ok, false);

    const badVersion = parseAndValidateImportJson(JSON.stringify({ schemaVersion: 99, nodes: [] }));
    assert.equal(badVersion.ok, false);

    const badKey = parseAndValidateImportJson(
      JSON.stringify({
        schemaVersion: 1,
        nodes: [{ publicKey: "not-hex!", savedName: "Bad" }],
      }),
    );
    assert.equal(badKey.ok, false);
    if (!badKey.ok) {
      assert.ok(badKey.errors.some((e) => e.includes("hexadecimal")));
    }
  });

  it("merges without duplicating or replaces cleanly", () => {
    const existing = addToWatchlist([], sampleRepeater, "2026-12-17T12:00:00.000Z");
    const incoming = [
      { publicKey: sampleRepeater.publicKey, savedName: "Brook Echo2 Repeater", addedAt: "2026-12-17T12:00:00.000Z" },
      { publicKey: sampleCompanion.publicKey, savedName: "Orange And Black", addedAt: "2026-12-17T12:05:00.000Z" },
    ];

    const merged = mergeWatchlists(existing, incoming, "merge");
    assert.equal(merged.items.length, 2);
    assert.equal(merged.addedCount, 1);
    assert.equal(merged.skippedDuplicates, 1);

    const replaced = mergeWatchlists(existing, [incoming[1]], "replace");
    assert.equal(replaced.items.length, 1);
    assert.equal(replaced.items[0].publicKey, sampleCompanion.publicKey);
  });
});

describe("Node filtering and sorting", () => {
  it("filters by real fields (search, role, status, region, hasLocation)", () => {
    const all = [sampleRepeater, sampleCompanion];

    assert.equal(filterAndSortNodes(all, { ...DEFAULT_FILTERS, search: "brook" }).length, 1);
    assert.equal(filterAndSortNodes(all, { ...DEFAULT_FILTERS, role: "companion" }).length, 1);
    assert.equal(filterAndSortNodes(all, { ...DEFAULT_FILTERS, status: "active" }).length, 1);
    assert.equal(filterAndSortNodes(all, { ...DEFAULT_FILTERS, region: "PIA" }).length, 1);
    assert.equal(filterAndSortNodes(all, { ...DEFAULT_FILTERS, hasLocation: "no" }).length, 1);
  });
});
