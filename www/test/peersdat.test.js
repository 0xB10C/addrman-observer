// Run with `node --test` in the www directory.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { looksLikeJSON, isTerrible } = require("../js/peersdat.js");

const bytes = (str) => new TextEncoder().encode(str);

test("JSON dumps are told apart from peers.dat files", () => {
  assert.equal(looksLikeJSON(bytes('{"new": {}}')), true);
  assert.equal(looksLikeJSON(bytes('\n\t {"new": {}}')), true);
  assert.equal(looksLikeJSON(bytes('﻿{"new": {}}')), true);
  assert.equal(looksLikeJSON(bytes("[]")), true);
  // mainnet peers.dat, zstd
  assert.equal(looksLikeJSON(new Uint8Array([0xf9, 0xbe, 0xb4, 0xd9, 4, 36])), false);
  assert.equal(looksLikeJSON(new Uint8Array([0x28, 0xb5, 0x2f, 0xfd])), false);
  assert.equal(looksLikeJSON(new Uint8Array([])), false);
});

const DAY = 24 * 60 * 60;
const NOW = 1_800_000_000;
const entry = (fields) => ({ time: NOW - 60, last_success: 0, attempts: 0, ...fields });

// The cases of AddrInfo::IsTerrible() in Bitcoin Core's src/addrman.cpp,
// with m_last_try = 0 as after loading peers.dat.
test("IsTerrible()", () => {
  assert.equal(isTerrible(entry({}), NOW), false);
  // came in a flying DeLorean
  assert.equal(isTerrible(entry({ time: NOW + 11 * 60 }), NOW), true);
  assert.equal(isTerrible(entry({ time: NOW + 10 * 60 }), NOW), false);
  // not seen in recent history
  assert.equal(isTerrible(entry({ time: NOW - 30 * DAY - 1 }), NOW), true);
  assert.equal(isTerrible(entry({ time: NOW - 30 * DAY }), NOW), false);
  // tried 3 times and never a success
  assert.equal(isTerrible(entry({ attempts: 3 }), NOW), true);
  assert.equal(isTerrible(entry({ attempts: 2 }), NOW), false);
  assert.equal(isTerrible(entry({ attempts: 3, last_success: NOW - DAY }), NOW), false);
  // 10 successive failures in the last week
  assert.equal(isTerrible(entry({ attempts: 10, last_success: NOW - 7 * DAY - 1 }), NOW), true);
  assert.equal(isTerrible(entry({ attempts: 10, last_success: NOW - 7 * DAY }), NOW), false);
  assert.equal(isTerrible(entry({ attempts: 9, last_success: NOW - 8 * DAY }), NOW), false);
});
