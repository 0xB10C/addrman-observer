// Run with `node --test` in the www directory.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getGroup, formatGroup, parseAddress, getMappedASAddress, getIPv4 } = require("../js/netgroup.js");

const NET_UNROUTABLE = 0;
const NET_IPV4 = 1;
const NET_IPV6 = 2;
const NET_ONION = 3;
const NET_I2P = 4;
const NET_CJDNS = 5;
const NET_INTERNAL = 6;

const hex = (str) => Array.from(Buffer.from(str, "hex"));

// The netbase_getgroup test case of Bitcoin Core's src/test/netbase_tests.cpp.
test("GetGroup() vectors of Bitcoin Core's netbase_getgroup test", () => {
  assert.deepEqual(getGroup("127.0.0.1", "not_publicly_routable"), [NET_UNROUTABLE]); // Local -> !Routable()
  assert.deepEqual(getGroup("10.0.0.1", "not_publicly_routable"), [NET_UNROUTABLE]); // RFC1918 -> !Routable()
  assert.deepEqual(getGroup("169.254.1.1", "not_publicly_routable"), [NET_UNROUTABLE]); // RFC3927 -> !Routable()
  assert.deepEqual(getGroup("1.2.3.4", "ipv4"), [NET_IPV4, 1, 2]); // IPv4
  assert.deepEqual(getGroup("::FFFF:0:102:304", "ipv4"), [NET_IPV4, 1, 2]); // RFC6145
  assert.deepEqual(getGroup("64:FF9B::102:304", "ipv4"), [NET_IPV4, 1, 2]); // RFC6052
  assert.deepEqual(getGroup("2002:102:304:9999:9999:9999:9999:9999", "ipv4"), [NET_IPV4, 1, 2]); // RFC3964
  assert.deepEqual(getGroup("2001:0:9999:9999:9999:9999:FEFD:FCFB", "ipv4"), [NET_IPV4, 1, 2]); // RFC4380
  assert.deepEqual(getGroup("2001:470:abcd:9999:9999:9999:9999:9999", "ipv6"), [NET_IPV6, 32, 1, 4, 112, 175]); // he.net
  assert.deepEqual(getGroup("2001:2001:9999:9999:9999:9999:9999:9999", "ipv6"), [NET_IPV6, 32, 1, 32, 1]); // IPv6
  // CreateInternal("baz.net"): the first 10 bytes of sha256("baz.net") are
  // 12929400eb4607c4ac07, which is shown as ckjjiahliyd4jlah.internal.
  assert.deepEqual(
    getGroup("ckjjiahliyd4jlah.internal", "internal"),
    [NET_INTERNAL, 0x12, 0x92, 0x94, 0x00, 0xeb, 0x46, 0x07, 0xc4, 0xac, 0x07],
  );
});

test("unparseable addresses have no group", () => {
  // Bitcoin Core's test gets {NET_UNROUTABLE} for 257.0.0.1, as its
  // ResolveIP() helper returns the invalid address :: if it can't parse it.
  assert.equal(getGroup("257.0.0.1", "ipv4"), null);
  assert.equal(getGroup("1.2.3", "ipv4"), null);
  assert.equal(getGroup("1:2:3:4:5:6:7:8:9", "ipv6"), null);
  assert.equal(getGroup("1::2::3", "ipv6"), null);
  assert.equal(getGroup("mfrggzak.onion", "onion"), null); // TOR, bogus length
  assert.equal(getGroup("mf*g zak.onion", "onion"), null); // TOR, invalid base32
  // TORv3, broken, with wrong version
  assert.equal(getGroup("pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscrye.onion", "onion"), null);
  // I2P, correct length, but decodes to less than the expected number of bytes
  assert.equal(getGroup("udhdrtrcetjm5sxzskjyr5ztpeszydbh4dpl3pl4utgqqw2v4jn=.b32.i2p", "i2p"), null);
  // I2P, valid but unsupported (56 Base32 characters)
  assert.equal(getGroup("pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscsad.b32.i2p", "i2p"), null);
  assert.equal(getGroup("1.2.3.4.5", "ipv4"), null);
  assert.equal(getGroup("1..3.4", "ipv4"), null);
  assert.equal(getGroup("1.2.3.", "ipv4"), null);
  assert.equal(getGroup("1.2.3.1234", "ipv4"), null);
  assert.equal(getGroup("", "ipv4"), null);
});

// The address strings and bytes of the BIP155 (un)serialization tests in
// Bitcoin Core's src/test/net_tests.cpp.
test("parses Tor, I2P and CJDNS addresses like Bitcoin Core", () => {
  assert.deepEqual(parseAddress("pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion", "onion"), {
    net: NET_ONION,
    addr: hex("79bcc625184b05194975c28b66b66b0469f7f6556fb1ac3189a79b40dda32f1f"),
  });
  assert.deepEqual(parseAddress("PG6Mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.ONION", "onion").addr,
    hex("79bcc625184b05194975c28b66b66b0469f7f6556fb1ac3189a79b40dda32f1f"));
  assert.deepEqual(parseAddress("ukeu3k5oycgaauneqgtnvselmt4yemvoilkln7jpvamvfx7dnkdq.b32.i2p", "i2p"), {
    net: NET_I2P,
    addr: hex("a2894dabaec08c0051a481a6dac88b64f98232ae42d4b6fd2fa81952dfe36a87"),
  });
  assert.equal(parseAddress("UDHDrtrcetjm5sxzskjyr5ztpeszydbh4dpl3pl4utgqqw2v4jna.b32.I2P", "i2p").net, NET_I2P);
  assert.deepEqual(parseAddress("fc00:1:2:3:4:5:6:7", "cjdns"), {
    net: NET_CJDNS,
    addr: hex("fc000001000200030004000500060007"),
  });
});

// Groups of addresses that Bitcoin Core's tests don't cover, derived from
// NetGroupManager::GetGroup() and the CNetAddr functions it uses.
test("GetGroup() of other networks and special addresses", () => {
  // Tor and I2P: the network class and the first 4 bits, the other 4 bits set
  assert.deepEqual(getGroup("pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion", "onion"), [NET_ONION, 0x7f]);
  assert.deepEqual(getGroup("ukeu3k5oycgaauneqgtnvselmt4yemvoilkln7jpvamvfx7dnkdq.b32.i2p", "i2p"), [NET_I2P, 0xaf]);
  // CJDNS: the constant first byte and the next 4 bits
  assert.deepEqual(getGroup("fc00:1:2:3:4:5:6:7", "cjdns"), [NET_CJDNS, 0xfc, 0x0f]);
  assert.deepEqual(getGroup("fc32:1:2:3:4:5:6:7", "cjdns"), [NET_CJDNS, 0xfc, 0x3f]);
  // the same address as IPv6 is a unique local address (RFC4193)
  assert.deepEqual(getGroup("fc00:1:2:3:4:5:6:7", "not_publicly_routable"), [NET_UNROUTABLE]);
  // IPv4-mapped IPv6 addresses are IPv4 addresses
  assert.deepEqual(getGroup("::ffff:1.2.3.4", "ipv4"), [NET_IPV4, 1, 2]);
  assert.deepEqual(getGroup("::ffff:102:304", "ipv4"), [NET_IPV4, 1, 2]);
  assert.deepEqual(getGroup("64:ff9b::1.2.3.4", "ipv4"), [NET_IPV4, 1, 2]);
  // internal addresses embedded in IPv6
  assert.deepEqual(
    getGroup("fd6b:88c0:8724:1292:9400:eb46:7c4:ac07", "internal"),
    [NET_INTERNAL, 0x12, 0x92, 0x94, 0x00, 0xeb, 0x46, 0x07, 0xc4, 0xac, 0x07],
  );
  // local and unroutable addresses
  for (const address of [
    "0.0.0.0", "0.1.2.3", "255.255.255.255", "192.168.1.1", "172.31.255.255", "198.18.0.0", "100.64.0.1",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "::1", "::", "fe80::1", "2001:db8::1", "3fff::1",
    "2001:10::1", "2001:20::1", "fd00::1", "fd87:d87e:eb43::1",
  ]) {
    assert.deepEqual(getGroup(address, "not_publicly_routable"), [NET_UNROUTABLE], address);
  }
  // not unroutable: just outside of the unroutable ranges
  assert.deepEqual(getGroup("172.32.0.1", "ipv4"), [NET_IPV4, 172, 32]);
  assert.deepEqual(getGroup("100.128.0.1", "ipv4"), [NET_IPV4, 100, 128]);
  assert.deepEqual(getGroup("3fff:1000::1", "ipv6"), [NET_IPV6, 0x3f, 0xff, 0x10, 0x00]);
  assert.deepEqual(getGroup("2001:30::1", "ipv6"), [NET_IPV6, 0x20, 0x01, 0x00, 0x30]);
  // he.net only for 2001:470::/32
  assert.deepEqual(getGroup("2001:471:abcd::1", "ipv6"), [NET_IPV6, 0x20, 0x01, 0x04, 0x71]);
});

test("group names", () => {
  assert.equal(formatGroup(null), "unrecognized address");
  assert.equal(formatGroup([NET_UNROUTABLE]), "unroutable");
  assert.equal(formatGroup([NET_IPV4, 1, 2]), "1.2.0.0/16");
  assert.equal(formatGroup([NET_IPV6, 32, 1, 32, 1]), "2001:2001::/32");
  assert.equal(formatGroup([NET_IPV6, 0x2a, 0x01, 0x00, 0x00]), "2a01::/32");
  assert.equal(formatGroup([NET_IPV6, 32, 1, 4, 112, 175]), "2001:470:a000::/36");
  assert.equal(formatGroup([NET_ONION, 0x7f]), "[op]*.onion");
  assert.equal(formatGroup([NET_I2P, 0xaf]), "[uv]*.b32.i2p");
  assert.equal(formatGroup([NET_CJDNS, 0xfc, 0x0f]), "fc00::/12");
  assert.equal(formatGroup([NET_CJDNS, 0xfc, 0x3f]), "fc30::/12");
  assert.equal(
    formatGroup([NET_INTERNAL, 0x12, 0x92, 0x94, 0x00, 0xeb, 0x46, 0x07, 0xc4, 0xac, 0x07]),
    "ckjjiahliyd4jlah.internal",
  );
  // the names of the groups of addresses match their addresses
  assert.ok("pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion".match(/^[op]/));
  assert.ok("ukeu3k5oycgaauneqgtnvselmt4yemvoilkln7jpvamvfx7dnkdq.b32.i2p".match(/^[uv]/));
});

// The addresses that NetGroupManager::GetMappedAS() looks up in the asmap.
test("GetMappedAS() lookup addresses", () => {
  const ipv4 = (a, b, c, d) => [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, a, b, c, d];
  assert.deepEqual(getMappedASAddress("1.2.3.4", "ipv4"), ipv4(1, 2, 3, 4));
  assert.deepEqual(getMappedASAddress("::ffff:1.2.3.4", "ipv4"), ipv4(1, 2, 3, 4));
  // the linked IPv4 address of IPv6 addresses
  assert.deepEqual(getMappedASAddress("::ffff:0:102:304", "ipv4"), ipv4(1, 2, 3, 4)); // RFC6145
  assert.deepEqual(getMappedASAddress("64:ff9b::102:304", "ipv4"), ipv4(1, 2, 3, 4)); // RFC6052
  assert.deepEqual(getMappedASAddress("2002:102:304:9999:9999:9999:9999:9999", "ipv4"), ipv4(1, 2, 3, 4)); // RFC3964
  assert.deepEqual(getMappedASAddress("2001:0:9999:9999:9999:9999:fefd:fcfb", "ipv4"), ipv4(1, 2, 3, 4)); // RFC4380
  // other IPv6 addresses as they are
  assert.deepEqual(getMappedASAddress("2001:2001:9999:9999:9999:9999:9999:9999", "ipv6"),
    hex("20012001999999999999999999999999"));
  assert.deepEqual(getMappedASAddress("2a01:4f8::1", "ipv6"), hex("2a0104f8000000000000000000000001"));
  // no AS
  for (const [address, network] of [
    ["10.0.0.1", "not_publicly_routable"], ["127.0.0.1", "not_publicly_routable"],
    ["2001:db8::1", "not_publicly_routable"], ["fe80::1", "not_publicly_routable"],
    ["pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion", "onion"],
    ["ukeu3k5oycgaauneqgtnvselmt4yemvoilkln7jpvamvfx7dnkdq.b32.i2p", "i2p"],
    ["fc00:1:2:3:4:5:6:7", "cjdns"], ["ckjjiahliyd4jlah.internal", "internal"],
    ["257.0.0.1", "ipv4"], ["", "ipv4"],
  ]) {
    assert.equal(getMappedASAddress(address, network), null, address);
  }
});

// The IPv4 addresses that the IPv4 map shows the addresses at.
test("IPv4 addresses and linked IPv4 addresses", () => {
  assert.equal(getIPv4("1.2.3.4", "ipv4"), 0x01020304);
  assert.equal(getIPv4("255.255.255.254", "ipv4"), 0xfffffffe);
  assert.equal(getIPv4("::ffff:1.2.3.4", "ipv4"), 0x01020304);
  // unroutable IPv4 addresses are IPv4 addresses too
  assert.equal(getIPv4("10.1.2.3", "not_publicly_routable"), 0x0a010203);
  assert.equal(getIPv4("127.0.0.1", "not_publicly_routable"), 0x7f000001);
  // IPv6 addresses with a linked IPv4 address, the ones of netbase_getgroup
  assert.equal(getIPv4("::FFFF:0:102:304", "ipv6"), 0x01020304); // RFC6145
  assert.equal(getIPv4("64:FF9B::102:304", "ipv6"), 0x01020304); // RFC6052
  assert.equal(getIPv4("2002:102:304:9999:9999:9999:9999:9999", "ipv6"), 0x01020304); // RFC3964
  assert.equal(getIPv4("2001:0:9999:9999:9999:9999:FEFD:FCFB", "ipv6"), 0x01020304); // RFC4380
  // the other addresses have no IPv4 address
  for (const [address, network] of [
    ["2001:2001::1", "ipv6"],
    ["2001:470:abcd::1", "ipv6"],
    ["::1", "not_publicly_routable"],
    ["pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion", "onion"],
    ["ukeu3k5oycgaauneqgtnvselmt4yemvoilkln7jpvamvfx7dnkdq.b32.i2p", "i2p"],
    ["fc00:1:2:3:4:5:6:7", "cjdns"],
    ["257.0.0.1", "ipv4"],
  ]) {
    assert.equal(getIPv4(address, network), null, address);
  }
});
