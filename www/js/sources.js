// Aggregates the addrman entries by their source: the peer that told the node
// about the address. A single source that fed a large share of the addrman
// can be a sign of an eclipse attack, or of a peer that relays many addresses
// of a few networks.

// Groups the addresses by their source and counts them. Like the other
// statistics, an address (and port) in several new table slots is counted
// once per table: Bitcoin Core keeps one source per address, whatever the
// number of slots it's in.
//
// entries are getrawaddrman entries with their table ("new" or "tried").
// options:
// - sourceKey(entry): the group of the source, e.g. the source address or its
//   netgroup. null groups the entries without one, e.g. without source AS.
// - addressGroup(entry): the netgroup of the address, to count the distinct
//   netgroups of the addresses of each source, and its largest ones.
// - topAddressGroups: the number of the largest address netgroups to keep
//   per source.
//
// Returns the number of addresses and an array of the sources, with the most
// addresses first.
function calcSourceStats(entries, { sourceKey, addressGroup, topAddressGroups = 5 }) {
  let sources = new Map();
  let seen = { new: new Set(), tried: new Set() };
  let total = 0;
  for (const entry of entries) {
    let addressKey = `${entry.address} ${entry.port}`;
    let tableSeen = seen[entry.table];
    if (tableSeen.has(addressKey)) {
      continue;
    }
    tableSeen.add(addressKey);
    total++;

    let key = sourceKey(entry);
    if (key === undefined) {
      key = null;
    }
    let source = sources.get(key);
    if (source === undefined) {
      source = {
        key: key,
        addresses: 0,
        new: 0,
        tried: 0,
        // network -> addresses
        networks: new Map(),
        // address netgroup -> addresses
        groups: new Map(),
        // the distinct source addresses in the group
        sourceAddresses: new Set(),
      };
      sources.set(key, source);
    }
    source.addresses++;
    source[entry.table]++;
    source.networks.set(entry.network, (source.networks.get(entry.network) || 0) + 1);
    let group = addressGroup(entry);
    source.groups.set(group, (source.groups.get(group) || 0) + 1);
    source.sourceAddresses.add(entry.source);
  }

  let byCount = (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  let result = Array.from(sources.values()).map((s) => ({
    key: s.key,
    addresses: s.addresses,
    new: s.new,
    tried: s.tried,
    share: total > 0 ? s.addresses / total : 0,
    networks: Array.from(s.networks).sort(byCount),
    groups: s.groups.size,
    topGroups: Array.from(s.groups).sort(byCount).slice(0, topAddressGroups),
    sources: s.sourceAddresses.size,
  }));
  result.sort((a, b) => b.addresses - a.addresses || compareKeys(a.key, b.key));
  return { total: total, sources: result };
}

// Sorts the keys of the sources with the same number of addresses, with the
// entries without key (null) last.
function compareKeys(a, b) {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  if (typeof a == "number" && typeof b == "number") {
    return a - b;
  }
  return String(a) < String(b) ? -1 : 1;
}

// How concentrated the addresses are on a few sources: the share of the
// largest source and of the largest 10, and the number of the largest sources
// that fed half of the addresses. The sources must be sorted, as returned by
// calcSourceStats().
function calcSourceConcentration(stats) {
  let shareOfTop = (n) => stats.sources.slice(0, n).reduce((sum, s) => sum + s.addresses, 0)
    / Math.max(1, stats.total);
  let half = 0;
  let sum = 0;
  for (const source of stats.sources) {
    if (sum * 2 >= stats.total) {
      break;
    }
    sum += source.addresses;
    half++;
  }
  return {
    sources: stats.sources.length,
    top1: shareOfTop(1),
    top10: shareOfTop(10),
    // the number of sources that fed half of the addresses
    half: half,
  };
}

// The largest sources, and the others summed up, e.g. for a chart that can't
// show all of them.
function splitTopSources(stats, n) {
  let top = stats.sources.slice(0, n);
  let rest = stats.sources.slice(n);
  let addresses = rest.reduce((sum, s) => sum + s.addresses, 0);
  return {
    top: top,
    other: {
      sources: rest.length,
      addresses: addresses,
      share: stats.total > 0 ? addresses / stats.total : 0,
    },
  };
}

if (typeof module !== "undefined") {
  module.exports = { calcSourceStats, calcSourceConcentration, splitTopSources };
}
