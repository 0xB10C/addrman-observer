// Run with `node --test` in the www directory.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { calcSourceStats, calcSourceConcentration, splitTopSources } = require("../js/sources.js");
const { getGroup, formatGroup } = require("../js/netgroup.js");

const entry = (table, address, source, extra = {}) => ({
  table: table,
  address: address,
  port: 8333,
  network: "ipv4",
  source: source,
  source_network: "ipv4",
  ...extra,
});

const bySource = {
  sourceKey: (e) => e.source,
  addressGroup: (e) => formatGroup(getGroup(e.address, e.network)),
};

test("counts the addresses per source, most addresses first", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("new", "1.1.0.2", "9.9.9.9"),
    entry("tried", "1.2.0.1", "9.9.9.9"),
    entry("new", "2.2.0.1", "8.8.8.8"),
    entry("new", "abc.onion", "8.8.8.8", { network: "onion" }),
    entry("tried", "3.3.0.1", "7.7.7.7"),
  ], bySource);
  assert.equal(stats.total, 6);
  assert.deepEqual(stats.sources.map((s) => [s.key, s.addresses, s.new, s.tried]), [
    ["9.9.9.9", 3, 2, 1],
    ["8.8.8.8", 2, 2, 0],
    ["7.7.7.7", 1, 0, 1],
  ]);
  assert.equal(stats.sources[0].share, 0.5);
  assert.deepEqual(stats.sources[1].networks, [["ipv4", 1], ["onion", 1]]);
});

test("counts an address in several new table slots once per table", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("tried", "1.1.0.1", "9.9.9.9"),
    // another port is another address
    entry("new", "1.1.0.1", "9.9.9.9", { port: 8334 }),
  ], bySource);
  assert.equal(stats.total, 3);
  assert.deepEqual(stats.sources.map((s) => [s.key, s.addresses, s.new, s.tried]), [["9.9.9.9", 3, 2, 1]]);
});

test("counts the distinct netgroups of the addresses of a source", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("new", "1.1.0.2", "9.9.9.9"),
    entry("new", "1.1.7.3", "9.9.9.9"),
    entry("new", "1.2.0.1", "9.9.9.9"),
    entry("new", "5.5.5.5", "9.9.9.9"),
    entry("new", "5.5.6.6", "9.9.9.9"),
  ], { ...bySource, topAddressGroups: 2 });
  let [source] = stats.sources;
  assert.equal(source.groups, 3);
  assert.deepEqual(source.topGroups, [["1.1.0.0/16", 3], ["5.5.0.0/16", 2]]);
});

test("groups the sources by netgroup and counts their addresses", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "9.9.0.1"),
    entry("new", "1.1.0.2", "9.9.0.2"),
    entry("new", "1.1.0.3", "9.9.0.2"),
    entry("new", "1.1.0.4", "8.8.0.1"),
  ], {
    ...bySource,
    sourceKey: (e) => formatGroup(getGroup(e.source, e.source_network)),
  });
  assert.deepEqual(stats.sources.map((s) => [s.key, s.addresses, s.sources]), [
    ["9.9.0.0/16", 3, 2],
    ["8.8.0.0/16", 1, 1],
  ]);
});

test("groups the entries without source key as null, after the others with as many addresses", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "9.9.9.9"),
    entry("new", "1.1.0.2", "8.8.8.8", { source_mapped_as: 64496 }),
    entry("new", "1.1.0.3", "7.7.7.7", { source_mapped_as: 64497 }),
    entry("new", "1.1.0.4", "7.7.7.7", { source_mapped_as: 64497 }),
  ], { ...bySource, sourceKey: (e) => e.source_mapped_as });
  assert.deepEqual(stats.sources.map((s) => [s.key, s.addresses]), [[64497, 2], [64496, 1], [null, 1]]);
});

test("sources with as many addresses are sorted by key", () => {
  let stats = calcSourceStats([
    entry("new", "1.1.0.1", "b"),
    entry("new", "1.1.0.2", "c"),
    entry("new", "1.1.0.3", "a"),
  ], bySource);
  assert.deepEqual(stats.sources.map((s) => s.key), ["a", "b", "c"]);
});

test("no entries", () => {
  let stats = calcSourceStats([], bySource);
  assert.deepEqual(stats, { total: 0, sources: [] });
  assert.deepEqual(calcSourceConcentration(stats), { sources: 0, top1: 0, top10: 0, half: 0 });
  assert.deepEqual(splitTopSources(stats, 3), { top: [], other: { sources: 0, addresses: 0, share: 0 } });
});

// A source that fed 60 of the 100 addresses, and 40 sources with one each.
function dominantSourceStats() {
  let entries = [];
  for (let i = 0; i < 60; i++) {
    entries.push(entry("new", `1.1.0.${i}`, "6.6.6.6"));
  }
  for (let i = 0; i < 40; i++) {
    entries.push(entry("new", `2.${i}.0.1`, `7.7.7.${i}`));
  }
  return calcSourceStats(entries, bySource);
}

test("the concentration of the addresses on the largest sources", () => {
  let concentration = calcSourceConcentration(dominantSourceStats());
  assert.equal(concentration.sources, 41);
  assert.equal(concentration.top1, 0.6);
  assert.equal(concentration.top10, 0.69);
  assert.equal(concentration.half, 1);

  // 4 sources with 25 addresses each: two of them fed half of the addresses
  let entries = [];
  for (let i = 0; i < 100; i++) {
    entries.push(entry("new", `1.1.${i}.1`, `9.9.9.${i % 4}`));
  }
  let even = calcSourceConcentration(calcSourceStats(entries, bySource));
  assert.equal(even.top1, 0.25);
  assert.equal(even.top10, 1);
  assert.equal(even.half, 2);
});

test("splits the largest sources from the others", () => {
  let split = splitTopSources(dominantSourceStats(), 3);
  assert.deepEqual(split.top.map((s) => [s.key, s.addresses]), [["6.6.6.6", 60], ["7.7.7.0", 1], ["7.7.7.1", 1]]);
  assert.deepEqual(split.other, { sources: 38, addresses: 38, share: 0.38 });
});
