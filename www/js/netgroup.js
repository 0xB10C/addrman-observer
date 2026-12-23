// The network group of an address, as used by Bitcoin Core's addrman to put
// addresses into buckets: a port of NetGroupManager::GetGroup() from
// src/netgroup.cpp for nodes without asmap, and of the CNetAddr functions it
// uses from src/netaddress.cpp. IPv4 addresses are grouped by /16, IPv6
// addresses by /32 (Hurricane Electric by /36), Tor and I2P addresses by the
// first 4 bits and CJDNS addresses by the first 12 bits. Nodes using asmap
// group IPv4 and IPv6 addresses by AS instead.
//
// The addresses are the strings of getrawaddrman (CNetAddr::ToStringAddr()).

// enum Network
const NET_UNROUTABLE = 0;
const NET_IPV4 = 1;
const NET_IPV6 = 2;
const NET_ONION = 3;
const NET_I2P = 4;
const NET_CJDNS = 5;
const NET_INTERNAL = 6;

const IPV4_IN_IPV6_PREFIX = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF];
const TORV2_IN_IPV6_PREFIX = [0xFD, 0x87, 0xD8, 0x7E, 0xEB, 0x43];
const INTERNAL_IN_IPV6_PREFIX = [0xFD, 0x6B, 0x88, 0xC0, 0x87, 0x24];
const CJDNS_PREFIX = 0xFC;
const ADDR_IPV4_SIZE = 4;
const ADDR_IPV6_SIZE = 16;
const ADDR_TORV3_SIZE = 32;
const ADDR_I2P_SIZE = 32;
const ADDR_INTERNAL_SIZE = 10;
const TORV3_VERSION = 3;
const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

function hasPrefix(bytes, prefix) {
  if (bytes.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] != prefix[i]) {
      return false;
    }
  }
  return true;
}

// Decodes unpadded base32 (RFC 4648, any case). Like Bitcoin Core's
// DecodeBase32(), the bits left over at the end must be fewer than 5 and zero.
function decodeBase32(str) {
  let bytes = [];
  let value = 0;
  let bits = 0;
  for (const c of str.toLowerCase()) {
    let v = BASE32_ALPHABET.indexOf(c);
    if (v < 0) {
      return null;
    }
    value = ((value << 5) | v) & 0xFFF;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xFF);
    }
  }
  if (bits >= 5 || (value & ((1 << bits) - 1)) != 0) {
    return null;
  }
  return bytes;
}

function encodeBase32(bytes) {
  let str = "";
  let value = 0;
  let bits = 0;
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xFFF;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      str += BASE32_ALPHABET[(value >> bits) & 31];
    }
  }
  if (bits > 0) {
    str += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return str;
}

function allBytesAre(bytes, value) {
  for (const b of bytes) {
    if (b != value) {
      return false;
    }
  }
  return true;
}

// Parses a dotted-decimal IPv4 address into 4 bytes.
function parseIPv4(str) {
  let bytes = [0];
  let digits = 0;
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c >= 48 && c <= 57 && digits < 3) { // 0-9
      bytes[bytes.length - 1] = bytes[bytes.length - 1] * 10 + (c - 48);
      digits++;
    } else if (c == 46 && digits > 0 && bytes.length < 4) { // .
      bytes.push(0);
      digits = 0;
    } else {
      return null;
    }
  }
  if (bytes.length != 4 || digits == 0 || bytes.some((b) => b > 255)) {
    return null;
  }
  return bytes;
}

// Parses an IPv6 address, with an optional "::" and optional IPv4 address in
// the last 32 bits, into 16 bytes.
function parseIPv6(str) {
  str = str.replace(/%.*$/, ""); // scope id
  let halves = str.split("::");
  if (halves.length > 2) {
    return null;
  }
  let toGroups = (half) => {
    if (half == "") {
      return [];
    }
    let groups = [];
    let parts = half.split(":");
    for (const [i, part] of parts.entries()) {
      if (i == parts.length - 1 && part.includes(".")) {
        let ipv4 = parseIPv4(part);
        if (!ipv4) {
          return null;
        }
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else if (/^[0-9a-fA-F]{1,4}$/.test(part)) {
        groups.push(parseInt(part, 16));
      } else {
        return null;
      }
    }
    return groups;
  };
  let head = toGroups(halves[0]);
  let tail = halves.length == 2 ? toGroups(halves[1]) : [];
  if (head === null || tail === null) {
    return null;
  }
  let groups;
  if (halves.length == 2) {
    if (head.length + tail.length > 7) {
      return null;
    }
    groups = head.concat(new Array(8 - head.length - tail.length).fill(0), tail);
  } else {
    if (head.length != 8) {
      return null;
    }
    groups = head;
  }
  return groups.flatMap((g) => [g >> 8, g & 0xFF]);
}

// Parses an address string into the network and address bytes of a CNetAddr
// (m_net and m_addr). The network of the address in the getrawaddrman output
// tells CJDNS addresses apart from IPv6 addresses with the same prefix.
// Returns null if the address can't be parsed.
function parseAddress(address, network) {
  let lower = address.toLowerCase();
  if (lower.endsWith(".onion")) {
    // TORv3: base32(PUBKEY | CHECKSUM | VERSION). Unlike Bitcoin Core, the
    // checksum isn't checked, as that would need SHA3-256.
    let bytes = decodeBase32(lower.slice(0, -".onion".length));
    if (!bytes || bytes.length != ADDR_TORV3_SIZE + 3 || bytes[ADDR_TORV3_SIZE + 2] != TORV3_VERSION) {
      return null;
    }
    return { net: NET_ONION, addr: bytes.slice(0, ADDR_TORV3_SIZE) };
  }
  if (lower.endsWith(".b32.i2p")) {
    let b32 = lower.slice(0, -".b32.i2p".length);
    let bytes = b32.length == 52 ? decodeBase32(b32) : null;
    if (!bytes || bytes.length != ADDR_I2P_SIZE) {
      return null;
    }
    return { net: NET_I2P, addr: bytes };
  }
  if (lower.endsWith(".internal")) {
    let bytes = decodeBase32(lower.slice(0, -".internal".length));
    if (!bytes || bytes.length != ADDR_INTERNAL_SIZE) {
      return null;
    }
    return { net: NET_INTERNAL, addr: bytes };
  }
  let ipv4 = parseIPv4(address);
  if (ipv4) {
    return { net: NET_IPV4, addr: ipv4 };
  }
  let ipv6 = parseIPv6(address);
  if (!ipv6) {
    return null;
  }
  if (network == "cjdns" && ipv6[0] == CJDNS_PREFIX) {
    return { net: NET_CJDNS, addr: ipv6 };
  }
  // CNetAddr::SetLegacyIPv6()
  if (hasPrefix(ipv6, IPV4_IN_IPV6_PREFIX)) {
    return { net: NET_IPV4, addr: ipv6.slice(IPV4_IN_IPV6_PREFIX.length) };
  }
  if (hasPrefix(ipv6, TORV2_IN_IPV6_PREFIX)) {
    // unsupported, like the invalid address ::
    return { net: NET_IPV6, addr: new Array(ADDR_IPV6_SIZE).fill(0) };
  }
  if (hasPrefix(ipv6, INTERNAL_IN_IPV6_PREFIX)) {
    return { net: NET_INTERNAL, addr: ipv6.slice(INTERNAL_IN_IPV6_PREFIX.length) };
  }
  return { net: NET_IPV6, addr: ipv6 };
}

// The CNetAddr functions used by GetGroup(), for a parsed address { net, addr }.
const netAddr = {
  isIPv4: (a) => a.net == NET_IPV4,
  isIPv6: (a) => a.net == NET_IPV6,
  isTor: (a) => a.net == NET_ONION,
  isI2P: (a) => a.net == NET_I2P,
  isCJDNS: (a) => a.net == NET_CJDNS,
  isInternal: (a) => a.net == NET_INTERNAL,
  isRFC1918: (a) => netAddr.isIPv4(a) && (
    a.addr[0] == 10 ||
    (a.addr[0] == 192 && a.addr[1] == 168) ||
    (a.addr[0] == 172 && a.addr[1] >= 16 && a.addr[1] <= 31)),
  isRFC2544: (a) => netAddr.isIPv4(a) && a.addr[0] == 198 && (a.addr[1] == 18 || a.addr[1] == 19),
  isRFC3927: (a) => netAddr.isIPv4(a) && hasPrefix(a.addr, [169, 254]),
  isRFC6598: (a) => netAddr.isIPv4(a) && a.addr[0] == 100 && a.addr[1] >= 64 && a.addr[1] <= 127,
  isRFC5737: (a) => netAddr.isIPv4(a) && (hasPrefix(a.addr, [192, 0, 2]) ||
    hasPrefix(a.addr, [198, 51, 100]) || hasPrefix(a.addr, [203, 0, 113])),
  isRFC3849: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x01, 0x0D, 0xB8]),
  isRFC9637: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x3F, 0xFF]) && (a.addr[2] & 0xF0) == 0x00,
  isRFC3964: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x02]),
  isRFC6052: (a) => netAddr.isIPv6(a) &&
    hasPrefix(a.addr, [0x00, 0x64, 0xFF, 0x9B, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  isRFC4380: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x01, 0x00, 0x00]),
  isRFC4862: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0xFE, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  isRFC4193: (a) => netAddr.isIPv6(a) && (a.addr[0] & 0xFE) == 0xFC,
  isRFC6145: (a) => netAddr.isIPv6(a) &&
    hasPrefix(a.addr, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0x00, 0x00]),
  isRFC4843: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x01, 0x00]) && (a.addr[3] & 0xF0) == 0x10,
  isRFC7343: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x01, 0x00]) && (a.addr[3] & 0xF0) == 0x20,
  isHeNet: (a) => netAddr.isIPv6(a) && hasPrefix(a.addr, [0x20, 0x01, 0x04, 0x70]),
  isLocal: (a) =>
    (netAddr.isIPv4(a) && (a.addr[0] == 127 || a.addr[0] == 0)) ||
    (netAddr.isIPv6(a) && allBytesAre(a.addr.slice(0, 15), 0) && a.addr[15] == 1),
  isValid: (a) => {
    if (netAddr.isIPv6(a) && allBytesAre(a.addr, 0)) {
      return false;
    }
    if (netAddr.isCJDNS(a) && a.addr[0] != CJDNS_PREFIX) {
      return false;
    }
    if (netAddr.isRFC3849(a) || netAddr.isRFC9637(a)) {
      return false;
    }
    if (netAddr.isInternal(a)) {
      return false;
    }
    if (netAddr.isIPv4(a) && (allBytesAre(a.addr, 0) || allBytesAre(a.addr, 0xFF))) {
      return false;
    }
    return true;
  },
  isRoutable: (a) => netAddr.isValid(a) && !(
    netAddr.isRFC1918(a) || netAddr.isRFC2544(a) || netAddr.isRFC3927(a) || netAddr.isRFC4862(a) ||
    netAddr.isRFC6598(a) || netAddr.isRFC5737(a) || netAddr.isRFC4193(a) || netAddr.isRFC4843(a) ||
    netAddr.isRFC7343(a) || netAddr.isLocal(a) || netAddr.isInternal(a)),
  hasLinkedIPv4: (a) => netAddr.isRoutable(a) && (netAddr.isIPv4(a) || netAddr.isRFC6145(a) ||
    netAddr.isRFC6052(a) || netAddr.isRFC3964(a) || netAddr.isRFC4380(a)),
  // as 4 bytes instead of a uint32_t
  getLinkedIPv4: (a) => {
    if (netAddr.isIPv4(a)) {
      return a.addr.slice(0, ADDR_IPV4_SIZE);
    } else if (netAddr.isRFC6052(a) || netAddr.isRFC6145(a)) {
      return a.addr.slice(-ADDR_IPV4_SIZE);
    } else if (netAddr.isRFC3964(a)) {
      return a.addr.slice(2, 2 + ADDR_IPV4_SIZE);
    } else if (netAddr.isRFC4380(a)) {
      return a.addr.slice(-ADDR_IPV4_SIZE).map((b) => ~b & 0xFF);
    }
    throw new Error("address without linked IPv4 address");
  },
  getNetClass: (a) => {
    if (netAddr.isInternal(a)) {
      return NET_INTERNAL;
    }
    if (!netAddr.isRoutable(a)) {
      return NET_UNROUTABLE;
    }
    if (netAddr.hasLinkedIPv4(a)) {
      return NET_IPV4;
    }
    return a.net;
  },
  getAddrBytes: (a) => {
    switch (a.net) {
      case NET_IPV4:
        return IPV4_IN_IPV6_PREFIX.concat(a.addr);
      case NET_INTERNAL:
        return INTERNAL_IN_IPV6_PREFIX.concat(a.addr);
      default:
        return a.addr;
    }
  },
};

// NetGroupManager::GetGroup() without asmap. Returns the group as an array of
// bytes, or null if the address can't be parsed.
function getGroup(address, network) {
  let a = parseAddress(address, network);
  if (!a) {
    return null;
  }
  let group = [netAddr.getNetClass(a)];
  let startByte = 0;
  let bits = 0;

  if (netAddr.isLocal(a)) {
    // all local addresses belong to the same group
  } else if (netAddr.isInternal(a)) {
    // all internal-usage addresses get their own group
    startByte = INTERNAL_IN_IPV6_PREFIX.length;
    bits = ADDR_INTERNAL_SIZE * 8;
  } else if (!netAddr.isRoutable(a)) {
    // all other unroutable addresses belong to the same group
  } else if (netAddr.hasLinkedIPv4(a)) {
    // IPv4 addresses (and mapped IPv4 addresses) use /16 groups
    let ipv4 = netAddr.getLinkedIPv4(a);
    group.push(ipv4[0], ipv4[1]);
    return group;
  } else if (netAddr.isTor(a) || netAddr.isI2P(a)) {
    bits = 4;
  } else if (netAddr.isCJDNS(a)) {
    // the first byte is the constant CJDNS_PREFIX
    bits = 12;
  } else if (netAddr.isHeNet(a)) {
    // for he.net, use /36 groups
    bits = 36;
  } else {
    // for the rest of the IPv6 network, use /32 groups
    bits = 32;
  }

  let addrBytes = netAddr.getAddrBytes(a);
  let numBytes = Math.floor(bits / 8);
  group.push(...addrBytes.slice(startByte, startByte + numBytes));
  bits %= 8;
  // for the last byte, push the bits and set the rest of the byte to 1
  if (bits > 0) {
    group.push(addrBytes[numBytes + startByte] | ((1 << (8 - bits)) - 1));
  }
  return group;
}

// The 16 bytes that NetGroupManager::GetMappedAS() looks up in the asmap for
// an address: IPv4 addresses and IPv6 addresses with a linked IPv4 address
// (6to4, Teredo, NAT64 and SIIT) as the IPv4-mapped IPv6 address of the IPv4
// address, other IPv6 addresses as they are. Returns null for the addresses
// that have no AS: unroutable addresses, the other networks and addresses that
// can't be parsed.
function getMappedASAddress(address, network) {
  let a = parseAddress(address, network);
  if (!a) {
    return null;
  }
  switch (netAddr.getNetClass(a)) {
    case NET_IPV4:
      return IPV4_IN_IPV6_PREFIX.concat(netAddr.getLinkedIPv4(a));
    case NET_IPV6:
      return a.addr.slice();
    default:
      return null;
  }
}

// The IPv4 address of an address as a number, e.g. 0x01020304 for 1.2.3.4:
// of IPv4 addresses, also unroutable ones, and the linked IPv4 address of
// IPv6 addresses with one (6to4, Teredo, NAT64 and SIIT), which Bitcoin Core
// groups like IPv4 addresses. Returns null for the other addresses and the
// addresses that can't be parsed.
function getIPv4(address, network) {
  let a = parseAddress(address, network);
  if (!a) {
    return null;
  }
  let bytes;
  if (netAddr.isIPv4(a)) {
    bytes = a.addr;
  } else if (netAddr.hasLinkedIPv4(a)) {
    bytes = netAddr.getLinkedIPv4(a);
  } else {
    return null;
  }
  return ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
}

// Formats an IPv6 prefix of the given bytes, e.g. 2001:db8::/32.
function formatIPv6Prefix(bytes, prefixLength) {
  let full = bytes.concat(new Array(ADDR_IPV6_SIZE - bytes.length).fill(0));
  let groups = [];
  for (let i = 0; i < ADDR_IPV6_SIZE; i += 2) {
    groups.push(((full[i] << 8) | full[i + 1]).toString(16));
  }
  // the trailing groups are always zero: compress them
  let last = groups.length;
  while (last > 0 && groups[last - 1] == "0") {
    last--;
  }
  let prefix = last < groups.length - 1 ? groups.slice(0, last).join(":") + "::" : groups.join(":");
  return `${prefix}/${prefixLength}`;
}

// A readable name for a group from getGroup(). Tor and I2P groups are named
// by the first base32 characters of their addresses, which encode the first 4
// bits: "[op]*.onion" is the group of the onion addresses starting with o or p.
function formatGroup(group) {
  if (group === null) {
    return "unrecognized address";
  }
  let firstChars = (byte) => `[${BASE32_ALPHABET[(byte >> 4) * 2]}${BASE32_ALPHABET[(byte >> 4) * 2 + 1]}]*`;
  switch (group[0]) {
    case NET_UNROUTABLE:
      return "unroutable";
    case NET_IPV4:
      return `${group[1]}.${group[2]}.0.0/16`;
    case NET_IPV6:
      // /32, or /36 for he.net with the last 4 bits set to 1
      return group.length == 6
        ? formatIPv6Prefix([...group.slice(1, 5), group[5] & 0xF0], 36)
        : formatIPv6Prefix(group.slice(1), 32);
    case NET_ONION:
      return `${firstChars(group[1])}.onion`;
    case NET_I2P:
      return `${firstChars(group[1])}.b32.i2p`;
    case NET_CJDNS:
      return formatIPv6Prefix([group[1], group[2] & 0xF0], 12);
    case NET_INTERNAL:
      return `${encodeBase32(group.slice(1))}.internal`;
    default:
      return group.join(",");
  }
}

// for the tests with node
if (typeof module !== "undefined") {
  module.exports = { getGroup, formatGroup, parseAddress, getMappedASAddress, getIPv4 };
}
