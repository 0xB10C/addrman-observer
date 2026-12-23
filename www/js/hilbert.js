// The Hilbert curve, as used by the IPv4 map: it fills a square of 2^order by
// 2^order cells, so that cells next to each other on the curve are next to
// each other in the square. On the map, the curve of order 16 goes through
// the 2^32 IPv4 addresses in numerical order. A prefix of an even length is
// then an aligned square, e.g. each /8 a block of 16 by 16 /16s, and a prefix
// of an odd length two of them side by side.
//
// The orientation is the one of the well-known IPv4 maps, e.g. xkcd's "Map of
// the Internet" (https://xkcd.com/195/) and ipv4-heatmap: the curve starts at
// the top left, the first row of /8s is 0, 1, 14, 15, 16, 19, …, 254, 255 and
// the curve ends at the top right. x grows to the right, y downwards.
//
// The indices are plain numbers below 2^(2 * order), not 32-bit integers, so
// that order 16 works for all IPv4 addresses.

// The cell [x, y] of the index d on the Hilbert curve of the order.
function hilbert_d2xy(order, d) {
  let x = 0;
  let y = 0;
  let t = d;
  for (let s = 1; s < 2 ** order; s *= 2) {
    let rx = (t >> 1) & 1;
    let ry = (t ^ rx) & 1;
    [x, y] = hilbert_rotate(s, x, y, rx, ry);
    x += s * rx;
    y += s * ry;
    t = Math.floor(t / 4);
  }
  return [x, y];
}

// The index of the cell [x, y] on the Hilbert curve of the order.
function hilbert_xy2d(order, x, y) {
  let d = 0;
  for (let s = 2 ** (order - 1); s >= 1; s /= 2) {
    let rx = (x & s) > 0 ? 1 : 0;
    let ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    [x, y] = hilbert_rotate(s, x, y, rx, ry);
  }
  return d;
}

// Rotates and flips a quadrant of size s, so that the curve in it is
// connected to the curve in the other quadrants.
function hilbert_rotate(s, x, y, rx, ry) {
  if (ry == 0) {
    if (rx == 1) {
      x = s - 1 - x;
      y = s - 1 - y;
    }
    return [y, x];
  }
  return [x, y];
}

// for the tests with node
if (typeof module !== "undefined") {
  module.exports = { hilbert_d2xy, hilbert_xy2d };
}
