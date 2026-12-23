// Run with `node --test` in the www directory.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { hilbert_d2xy, hilbert_xy2d } = require("../js/hilbert.js");

// The cells of all indices on the curve of the order.
function cells(order) {
  return Array.from({ length: 4 ** order }, (_, d) => hilbert_d2xy(order, d));
}

test("the curve goes through every cell once", () => {
  for (const order of [1, 2, 3, 4, 8]) {
    let size = 2 ** order;
    let seen = new Set();
    for (const [d, [x, y]] of cells(order).entries()) {
      assert.ok(x >= 0 && x < size && y >= 0 && y < size, `${d} at ${x},${y}`);
      seen.add(y * size + x);
      assert.equal(hilbert_xy2d(order, x, y), d);
    }
    assert.equal(seen.size, 4 ** order);
  }
});

test("consecutive indices are neighbours", () => {
  for (const order of [1, 2, 3, 4, 8]) {
    let c = cells(order);
    for (let d = 1; d < c.length; d++) {
      let distance = Math.abs(c[d][0] - c[d - 1][0]) + Math.abs(c[d][1] - c[d - 1][1]);
      assert.equal(distance, 1, `${d - 1} and ${d}`);
    }
  }
});

test("all IPv4 addresses: order 16", () => {
  assert.deepEqual(hilbert_d2xy(16, 0), [0, 0]);
  assert.deepEqual(hilbert_d2xy(16, 2 ** 32 - 1), [65535, 0]);
  assert.equal(hilbert_xy2d(16, 65535, 0), 2 ** 32 - 1);
  // addresses with the highest bit set, which don't fit into an int32
  for (let i = 0; i < 1000; i++) {
    let d = Math.floor(Math.random() * 2 ** 32);
    let [x, y] = hilbert_d2xy(16, d);
    assert.equal(hilbert_xy2d(16, x, y), d, `${d}`);
    let [nx, ny] = hilbert_d2xy(16, Math.min(d + 1, 2 ** 32 - 1));
    assert.ok(Math.abs(nx - x) + Math.abs(ny - y) <= 1, `${d}`);
  }
});

// The first rows of /8s of xkcd's "Map of the Internet" (https://xkcd.com/195/)
test("the orientation of the well-known IPv4 maps", () => {
  let row = (y) => Array.from({ length: 16 }, (_, x) => hilbert_xy2d(4, x, y));
  assert.deepEqual(row(0), [0, 1, 14, 15, 16, 19, 20, 21, 234, 235, 236, 239, 240, 241, 254, 255]);
  assert.deepEqual(row(1), [3, 2, 13, 12, 17, 18, 23, 22, 233, 232, 237, 238, 243, 242, 253, 252]);
  // the quadrants of 64 /8s: top left, bottom left, bottom right, top right
  for (let a = 0; a < 256; a++) {
    let [x, y] = hilbert_d2xy(4, a);
    assert.equal([[0, 0], [0, 1], [1, 1], [1, 0]][Math.floor(a / 64)].join(), [Math.floor(x / 8), Math.floor(y / 8)].join(), a);
  }
});

test("each /8 is an aligned block of 16 by 16 /16s", () => {
  for (let a = 0; a < 256; a++) {
    let [bx, by] = hilbert_d2xy(4, a);
    for (let b = 0; b < 256; b++) {
      let [x, y] = hilbert_d2xy(8, a * 256 + b);
      assert.deepEqual([Math.floor(x / 16), Math.floor(y / 16)], [bx, by], `${a}.${b}`);
    }
  }
});

test("a prefix of the address is the cell of the address on a coarser map", () => {
  for (const d of [0, 0x01020304, 0x7fffffff, 0x80000000, 0xc0a80101, 0xdeadbeef, 0xffffffff]) {
    let [x, y] = hilbert_d2xy(16, d);
    for (const bits of [8, 16, 24]) {
      let shift = (32 - bits) / 2;
      assert.deepEqual(
        hilbert_d2xy(bits / 2, Math.floor(d / 2 ** (32 - bits))),
        [Math.floor(x / 2 ** shift), Math.floor(y / 2 ** shift)],
        `${d} /${bits}`,
      );
    }
  }
  // 1.2.3.4 is in the 1/8 block, right of the 0/8 block
  let [x, y] = hilbert_d2xy(16, 0x01020304);
  assert.deepEqual([Math.floor(x / 4096), Math.floor(y / 4096)], [1, 0]);
});
