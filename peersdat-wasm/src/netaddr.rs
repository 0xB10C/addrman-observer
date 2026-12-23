//! Network addresses as Bitcoin Core's CNetAddr and CService: how they are
//! read from peers.dat, shown, grouped and keyed. A port of the parts of
//! src/netaddress.cpp, src/netaddress.h and src/netgroup.cpp that addrman
//! uses.

use sha3::{Digest, Sha3_256};

use crate::reader::Reader;

/// The network of an address (Bitcoin Core's `enum Network`). The values are
/// the ones Bitcoin Core uses, as they are part of the netgroups.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Network {
    Unroutable = 0,
    Ipv4 = 1,
    Ipv6 = 2,
    Onion = 3,
    I2p = 4,
    Cjdns = 5,
    Internal = 6,
}

impl Network {
    /// The name of the network, as getrawaddrman shows it (GetNetworkName()).
    pub fn name(self) -> &'static str {
        match self {
            Network::Unroutable => "not_publicly_routable",
            Network::Ipv4 => "ipv4",
            Network::Ipv6 => "ipv6",
            Network::Onion => "onion",
            Network::I2p => "i2p",
            Network::Cjdns => "cjdns",
            Network::Internal => "internal",
        }
    }
}

const IPV4_IN_IPV6_PREFIX: [u8; 12] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF];
const TORV2_IN_IPV6_PREFIX: [u8; 6] = [0xFD, 0x87, 0xD8, 0x7E, 0xEB, 0x43];
const INTERNAL_IN_IPV6_PREFIX: [u8; 6] = [0xFD, 0x6B, 0x88, 0xC0, 0x87, 0x24];
const CJDNS_PREFIX: u8 = 0xFC;
const ADDR_IPV4_SIZE: usize = 4;
const ADDR_IPV6_SIZE: usize = 16;
const ADDR_TORV3_SIZE: usize = 32;
const ADDR_I2P_SIZE: usize = 32;
const ADDR_CJDNS_SIZE: usize = 16;
const ADDR_INTERNAL_SIZE: usize = 10;
/// CNetAddr::MAX_ADDRV2_SIZE
const MAX_ADDRV2_SIZE: u64 = 512;

// BIP155 network ids
const BIP155_IPV4: u8 = 1;
const BIP155_IPV6: u8 = 2;
const BIP155_TORV3: u8 = 4;
const BIP155_I2P: u8 = 5;
const BIP155_CJDNS: u8 = 6;

/// A network address (CNetAddr): the network it's stored as (`m_net`, never
/// [`Network::Unroutable`]) and its bytes (`m_addr`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetAddr {
    net: Network,
    addr: Vec<u8>,
}

impl NetAddr {
    /// The unspecified IPv6 address `::`, which isn't valid. Core reads
    /// unsupported addresses (e.g. TORv2) as this address.
    fn invalid() -> NetAddr {
        NetAddr {
            net: Network::Ipv6,
            addr: vec![0; ADDR_IPV6_SIZE],
        }
    }

    #[cfg(test)]
    pub fn new(net: Network, addr: &[u8]) -> NetAddr {
        NetAddr {
            net,
            addr: addr.to_vec(),
        }
    }

    /// CNetAddr::SetLegacyIPv6()
    fn from_legacy_ipv6(ipv6: &[u8; ADDR_IPV6_SIZE]) -> NetAddr {
        if ipv6.starts_with(&IPV4_IN_IPV6_PREFIX) {
            NetAddr {
                net: Network::Ipv4,
                addr: ipv6[IPV4_IN_IPV6_PREFIX.len()..].to_vec(),
            }
        } else if ipv6.starts_with(&TORV2_IN_IPV6_PREFIX) {
            NetAddr::invalid()
        } else if ipv6.starts_with(&INTERNAL_IN_IPV6_PREFIX) {
            NetAddr {
                net: Network::Internal,
                addr: ipv6[INTERNAL_IN_IPV6_PREFIX.len()..].to_vec(),
            }
        } else {
            NetAddr {
                net: Network::Ipv6,
                addr: ipv6.to_vec(),
            }
        }
    }

    /// Reads an address in the pre-BIP155 encoding (UnserializeV1Stream()).
    pub fn read_v1(r: &mut Reader) -> Result<NetAddr, String> {
        Ok(NetAddr::from_legacy_ipv6(&r.array::<ADDR_IPV6_SIZE>()?))
    }

    /// Reads an address in the BIP155 encoding (UnserializeV2Stream()).
    /// Addresses of unknown networks, TORv2 and IPv4 or TORv2 embedded in
    /// IPv6 are read as an invalid address, like Core does.
    pub fn read_v2(r: &mut Reader) -> Result<NetAddr, String> {
        let bip155_net = r.u8()?;
        let size = r.compact_size(true)?;
        if size > MAX_ADDRV2_SIZE {
            return Err(format!("address too long: {size} > {MAX_ADDRV2_SIZE}"));
        }
        let size = size as usize;
        let (net, expected) = match bip155_net {
            BIP155_IPV4 => (Network::Ipv4, ADDR_IPV4_SIZE),
            BIP155_IPV6 => (Network::Ipv6, ADDR_IPV6_SIZE),
            BIP155_TORV3 => (Network::Onion, ADDR_TORV3_SIZE),
            BIP155_I2P => (Network::I2p, ADDR_I2P_SIZE),
            BIP155_CJDNS => (Network::Cjdns, ADDR_CJDNS_SIZE),
            _ => {
                // from the future, or TORv2: ignored
                r.bytes(size)?;
                return Ok(NetAddr::invalid());
            }
        };
        if size != expected {
            return Err(format!(
                "BIP155 {} address with length {size} (should be {expected})",
                net.name()
            ));
        }
        let addr = r.bytes(size)?.to_vec();
        if net == Network::Ipv6 {
            if addr.starts_with(&INTERNAL_IN_IPV6_PREFIX) {
                return Ok(NetAddr {
                    net: Network::Internal,
                    addr: addr[INTERNAL_IN_IPV6_PREFIX.len()..].to_vec(),
                });
            }
            if addr.starts_with(&IPV4_IN_IPV6_PREFIX) || addr.starts_with(&TORV2_IN_IPV6_PREFIX) {
                return Ok(NetAddr::invalid());
            }
        }
        Ok(NetAddr { net, addr })
    }

    fn is_ipv4(&self) -> bool {
        self.net == Network::Ipv4
    }

    fn is_ipv6(&self) -> bool {
        self.net == Network::Ipv6
    }

    fn is_internal(&self) -> bool {
        self.net == Network::Internal
    }

    fn ipv4_prefix(&self, prefix: &[u8]) -> bool {
        self.is_ipv4() && self.addr.starts_with(prefix)
    }

    fn ipv6_prefix(&self, prefix: &[u8]) -> bool {
        self.is_ipv6() && self.addr.starts_with(prefix)
    }

    fn is_rfc1918(&self) -> bool {
        self.is_ipv4()
            && (self.addr[0] == 10
                || (self.addr[0] == 192 && self.addr[1] == 168)
                || (self.addr[0] == 172 && (16..=31).contains(&self.addr[1])))
    }

    fn is_rfc2544(&self) -> bool {
        self.is_ipv4() && self.addr[0] == 198 && (self.addr[1] == 18 || self.addr[1] == 19)
    }

    fn is_rfc3927(&self) -> bool {
        self.ipv4_prefix(&[169, 254])
    }

    fn is_rfc6598(&self) -> bool {
        self.is_ipv4() && self.addr[0] == 100 && (64..=127).contains(&self.addr[1])
    }

    fn is_rfc5737(&self) -> bool {
        self.ipv4_prefix(&[192, 0, 2])
            || self.ipv4_prefix(&[198, 51, 100])
            || self.ipv4_prefix(&[203, 0, 113])
    }

    fn is_rfc3849(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x01, 0x0D, 0xB8])
    }

    fn is_rfc9637(&self) -> bool {
        self.ipv6_prefix(&[0x3F, 0xFF]) && (self.addr[2] & 0xF0) == 0
    }

    fn is_rfc3964(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x02])
    }

    fn is_rfc6052(&self) -> bool {
        self.ipv6_prefix(&[0x00, 0x64, 0xFF, 0x9B, 0, 0, 0, 0, 0, 0, 0, 0])
    }

    fn is_rfc4380(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x01, 0x00, 0x00])
    }

    fn is_rfc4862(&self) -> bool {
        self.ipv6_prefix(&[0xFE, 0x80, 0, 0, 0, 0, 0, 0])
    }

    fn is_rfc4193(&self) -> bool {
        self.is_ipv6() && (self.addr[0] & 0xFE) == 0xFC
    }

    fn is_rfc6145(&self) -> bool {
        self.ipv6_prefix(&[0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0, 0])
    }

    fn is_rfc4843(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x01, 0x00]) && (self.addr[3] & 0xF0) == 0x10
    }

    fn is_rfc7343(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x01, 0x00]) && (self.addr[3] & 0xF0) == 0x20
    }

    fn is_he_net(&self) -> bool {
        self.ipv6_prefix(&[0x20, 0x01, 0x04, 0x70])
    }

    fn is_local(&self) -> bool {
        if self.is_ipv4() && (self.addr[0] == 127 || self.addr[0] == 0) {
            return true;
        }
        let mut loopback = [0u8; ADDR_IPV6_SIZE];
        loopback[15] = 1;
        self.is_ipv6() && self.addr == loopback
    }

    /// CNetAddr::IsValid()
    pub fn is_valid(&self) -> bool {
        if self.is_ipv6() && self.addr.iter().all(|&b| b == 0) {
            return false;
        }
        if self.net == Network::Cjdns && self.addr[0] != CJDNS_PREFIX {
            return false;
        }
        if self.is_rfc3849() || self.is_rfc9637() || self.is_internal() {
            return false;
        }
        if self.is_ipv4() && (self.addr == [0, 0, 0, 0] || self.addr == [0xFF, 0xFF, 0xFF, 0xFF]) {
            return false;
        }
        true
    }

    /// CNetAddr::IsRoutable()
    pub fn is_routable(&self) -> bool {
        self.is_valid()
            && !(self.is_rfc1918()
                || self.is_rfc2544()
                || self.is_rfc3927()
                || self.is_rfc4862()
                || self.is_rfc6598()
                || self.is_rfc5737()
                || self.is_rfc4193()
                || self.is_rfc4843()
                || self.is_rfc7343()
                || self.is_local()
                || self.is_internal())
    }

    fn has_linked_ipv4(&self) -> bool {
        self.is_routable()
            && (self.is_ipv4()
                || self.is_rfc6145()
                || self.is_rfc6052()
                || self.is_rfc3964()
                || self.is_rfc4380())
    }

    /// CNetAddr::GetLinkedIPv4(), only for addresses with a linked IPv4
    /// address.
    fn linked_ipv4(&self) -> u32 {
        let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
        if self.is_ipv4() {
            be32(&self.addr)
        } else if self.is_rfc6052() || self.is_rfc6145() {
            be32(&self.addr[12..])
        } else if self.is_rfc3964() {
            be32(&self.addr[2..6])
        } else {
            // RFC4380, Teredo: bitflipped
            !be32(&self.addr[12..])
        }
    }

    /// CNetAddr::GetNetClass(), the network getrawaddrman shows.
    pub fn net_class(&self) -> Network {
        if self.is_internal() {
            Network::Internal
        } else if !self.is_routable() {
            Network::Unroutable
        } else if self.has_linked_ipv4() {
            Network::Ipv4
        } else {
            self.net
        }
    }

    /// CNetAddr::GetAddrBytes(): IPv4, IPv6 and internal addresses in the
    /// 16 byte pre-BIP155 encoding, the others as they are.
    fn addr_bytes(&self) -> Vec<u8> {
        match self.net {
            Network::Ipv4 => [&IPV4_IN_IPV6_PREFIX[..], &self.addr].concat(),
            Network::Internal => [&INTERNAL_IN_IPV6_PREFIX[..], &self.addr].concat(),
            _ => self.addr.clone(),
        }
    }

    /// The 16 bytes the asmap is looked up with, or None if the address isn't
    /// looked up in the asmap (NetGroupManager::GetMappedAS()).
    pub fn asmap_bytes(&self) -> Option<[u8; 16]> {
        match self.net_class() {
            Network::Ipv4 | Network::Ipv6 => {}
            _ => return None,
        }
        let mut bytes = [0u8; 16];
        if self.has_linked_ipv4() {
            bytes[..12].copy_from_slice(&IPV4_IN_IPV6_PREFIX);
            bytes[12..].copy_from_slice(&self.linked_ipv4().to_be_bytes());
        } else {
            bytes.copy_from_slice(&self.addr);
        }
        Some(bytes)
    }

    /// NetGroupManager::GetGroup(): the AS for addresses with a mapped AS
    /// (`asn` not 0), otherwise the netgroup Core uses without asmap.
    pub fn group(&self, asn: u32) -> Vec<u8> {
        if asn != 0 {
            let mut group = vec![Network::Ipv6 as u8];
            group.extend_from_slice(&asn.to_le_bytes());
            return group;
        }
        let mut group = vec![self.net_class() as u8];
        let mut start = 0;
        let mut bits = 0;
        if self.is_local() {
            // all local addresses belong to the same group
        } else if self.is_internal() {
            start = INTERNAL_IN_IPV6_PREFIX.len();
            bits = ADDR_INTERNAL_SIZE * 8;
        } else if !self.is_routable() {
            // all other unroutable addresses belong to the same group
        } else if self.has_linked_ipv4() {
            let ipv4 = self.linked_ipv4();
            group.push((ipv4 >> 24) as u8);
            group.push((ipv4 >> 16) as u8);
            return group;
        } else if self.net == Network::Onion || self.net == Network::I2p {
            bits = 4;
        } else if self.net == Network::Cjdns {
            bits = 12;
        } else if self.is_he_net() {
            bits = 36;
        } else {
            bits = 32;
        }
        let bytes = self.addr_bytes();
        let num_bytes = bits / 8;
        group.extend_from_slice(&bytes[start..start + num_bytes]);
        let rest = bits % 8;
        if rest > 0 {
            group.push(bytes[start + num_bytes] | ((1u8 << (8 - rest)) - 1));
        }
        group
    }
}

impl std::fmt::Display for NetAddr {
    /// CNetAddr::ToStringAddr()
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.net {
            Network::Ipv4 => {
                let a = &self.addr;
                write!(f, "{}.{}.{}.{}", a[0], a[1], a[2], a[3])
            }
            Network::Ipv6 | Network::Cjdns => f.write_str(&ipv6_to_string(&self.addr)),
            Network::Onion => {
                let mut bytes = self.addr.clone();
                bytes.extend_from_slice(&torv3_checksum(&self.addr));
                bytes.push(TORV3_VERSION);
                write!(f, "{}.onion", encode_base32(&bytes, false))
            }
            Network::I2p => write!(f, "{}.b32.i2p", encode_base32(&self.addr, false)),
            Network::Internal => write!(f, "{}.internal", encode_base32(&self.addr, true)),
            Network::Unroutable => unreachable!("m_net is never NET_UNROUTABLE"),
        }
    }
}

/// An address and port (CService).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Service {
    pub addr: NetAddr,
    pub port: u16,
}

impl Service {
    /// CService::GetKey(): the address bytes and the port, big endian.
    pub fn key(&self) -> Vec<u8> {
        let mut key = self.addr.addr_bytes();
        key.extend_from_slice(&self.port.to_be_bytes());
        key
    }
}

const TORV3_VERSION: u8 = 3;

/// The TORv3 checksum: SHA3-256(".onion checksum" | PUBKEY | VERSION)[:2]
fn torv3_checksum(pubkey: &[u8]) -> [u8; 2] {
    let mut hasher = Sha3_256::new();
    hasher.update(b".onion checksum");
    hasher.update(pubkey);
    hasher.update([TORV3_VERSION]);
    let hash = hasher.finalize();
    [hash[0], hash[1]]
}

/// EncodeBase32() of src/util/strencodings.cpp: lower case RFC 4648 base32.
fn encode_base32(input: &[u8], pad: bool) -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghijklmnopqrstuvwxyz234567";
    let mut out = String::with_capacity(input.len().div_ceil(5) * 8);
    let mut acc: u32 = 0;
    let mut bits = 0;
    for &byte in input {
        acc = (acc << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((acc >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((acc << (5 - bits)) & 31) as usize] as char);
    }
    if pad {
        while !out.len().is_multiple_of(8) {
            out.push('=');
        }
    }
    out
}

/// IPv6ToString() of src/netaddress.cpp: RFC 5952 with the first of the
/// longest runs of at least two zero groups replaced by "::".
fn ipv6_to_string(a: &[u8]) -> String {
    let groups: Vec<u16> = a
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_be_bytes(*c))
        .collect();
    let (mut longest_start, mut longest_len) = (0, 0);
    let (mut current_start, mut current_len) = (0, 0);
    for (i, &group) in groups.iter().enumerate() {
        if group != 0 {
            current_start = i + 1;
            current_len = 0;
            continue;
        }
        current_len += 1;
        if current_len > longest_len {
            longest_start = current_start;
            longest_len = current_len;
        }
    }
    let mut r = String::with_capacity(39);
    for (i, &group) in groups.iter().enumerate() {
        if longest_len >= 2 && i >= longest_start && i < longest_start + longest_len {
            if i == longest_start {
                r.push_str("::");
            }
            continue;
        }
        if !r.is_empty() && !r.ends_with(':') {
            r.push(':');
        }
        r.push_str(&format!("{group:x}"));
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v4(s: &str) -> NetAddr {
        let ip: std::net::Ipv4Addr = s.parse().unwrap();
        NetAddr::new(Network::Ipv4, &ip.octets())
    }

    fn v6(s: &str) -> NetAddr {
        let ip: std::net::Ipv6Addr = s.parse().unwrap();
        NetAddr::new(Network::Ipv6, &ip.octets())
    }

    #[test]
    fn ipv6_strings() {
        // the cases of Core's src/test/netbase_tests.cpp
        for (addr, expected) in [
            ("::", "::"),
            ("::1", "::1"),
            ("1::", "1::"),
            ("1:0:0:0:1:0:0:1", "1::1:0:0:1"),
            ("1:0:1:0:1:0:1:0", "1:0:1:0:1:0:1:0"),
            ("2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"),
            ("1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7:8"),
            ("1:2:0:0:5:0:0:8", "1:2::5:0:0:8"),
            ("::ffff:0:102:304", "::ffff:0:102:304"),
        ] {
            assert_eq!(v6(addr).to_string(), expected, "{addr}");
        }
    }

    fn decode_base32(s: &str) -> Vec<u8> {
        let mut out = Vec::new();
        let (mut acc, mut bits) = (0u32, 0);
        for c in s.bytes() {
            let v = b"abcdefghijklmnopqrstuvwxyz234567"
                .iter()
                .position(|&a| a == c)
                .unwrap();
            acc = (acc << 5) | v as u32;
            bits += 5;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
            }
        }
        out
    }

    #[test]
    fn special_strings() {
        // from Core's src/test/net_tests.cpp
        // the public key of the address is the first 32 of the 35 bytes, the
        // checksum and version must be computed again
        let onion = "pg6mmjiyjmcrsslvykfwnntlaru7p5svn6y2ymmju6nubxndf4pscryd.onion";
        let decoded = decode_base32(onion.strip_suffix(".onion").unwrap());
        assert_eq!(decoded.len(), 35);
        assert_eq!(
            NetAddr::new(Network::Onion, &decoded[..32]).to_string(),
            onion
        );
        let i2p = NetAddr::new(Network::I2p, &[0; 32]);
        assert_eq!(
            i2p.to_string(),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.b32.i2p"
        );
        let cjdns = NetAddr::new(Network::Cjdns, &v6("fc00:1:2::3").addr);
        assert_eq!(cjdns.to_string(), "fc00:1:2::3");
        // CNetAddr::SetInternal("esffpp"): the first 10 bytes of its SHA256 hash
        use sha2::{Digest as _, Sha256};
        let internal = NetAddr::new(Network::Internal, &Sha256::digest(b"esffpp")[..10]);
        assert_eq!(internal.to_string(), "esffpvrt3wpeaygy.internal");
    }

    #[test]
    fn net_classes() {
        assert_eq!(v4("1.2.3.4").net_class(), Network::Ipv4);
        assert_eq!(v4("10.0.0.1").net_class(), Network::Unroutable);
        assert_eq!(v4("127.0.0.1").net_class(), Network::Unroutable);
        assert_eq!(v6("2001:470::1").net_class(), Network::Ipv6);
        // 6to4 and Teredo have a linked IPv4 address
        assert_eq!(v6("2002:102:304::1").net_class(), Network::Ipv4);
        assert_eq!(v6("2001:0::1").net_class(), Network::Ipv4);
        assert_eq!(v6("fc00::1").net_class(), Network::Unroutable);
        assert_eq!(v6("2001:db8::1").net_class(), Network::Unroutable);
        assert!(!v6("2001:db8::1").is_valid());
        assert!(!v6("::").is_valid());
        let cjdns = NetAddr::new(Network::Cjdns, &v6("fc00::1").addr);
        assert_eq!(cjdns.net_class(), Network::Cjdns);
        let bad_cjdns = NetAddr::new(Network::Cjdns, &v6("fd00::1").addr);
        assert!(!bad_cjdns.is_valid());
    }

    #[test]
    fn groups() {
        // from Core's src/test/netbase_tests.cpp (netbase_getgroup)
        assert_eq!(v4("127.0.0.1").group(0), vec![0]);
        assert_eq!(v4("10.0.0.1").group(0), vec![0]);
        assert_eq!(v4("169.254.1.1").group(0), vec![0]);
        assert_eq!(v4("1.2.3.4").group(0), vec![1, 1, 2]);
        assert_eq!(v6("::ffff:0:102:304").group(0), vec![1, 1, 2]); // RFC6145
        assert_eq!(v6("64:ff9b::102:304").group(0), vec![1, 1, 2]); // RFC6052
        assert_eq!(
            v6("2002:102:304:9999:9999:9999:9999:9999").group(0),
            vec![1, 1, 2]
        ); // RFC3964
        assert_eq!(
            v6("2001:0:9999:9999:9999:9999:fefd:fcfb").group(0),
            vec![1, 1, 2]
        ); // RFC4380
        assert_eq!(
            v6("2001:470:abcd:9999:9999:9999:9999:9999").group(0),
            vec![2, 0x20, 0x01, 0x04, 0x70, 0xaf]
        );
        assert_eq!(
            v6("2001:2001:9999:9999:9999:9999:9999:9999").group(0),
            vec![2, 0x20, 0x01, 0x20, 0x01]
        );
        let cjdns = NetAddr::new(Network::Cjdns, &v6("fc00:1:2::3").addr);
        assert_eq!(cjdns.group(0), vec![5, 0xfc, 0x0f]);
        // with a mapped AS
        assert_eq!(v4("1.2.3.4").group(0x01020304), vec![2, 4, 3, 2, 1]);
    }

    #[test]
    fn asmap_bytes() {
        let mapped = |a: &NetAddr| a.asmap_bytes().map(std::net::Ipv6Addr::from);
        assert_eq!(
            mapped(&v4("1.2.3.4")),
            Some("::ffff:1.2.3.4".parse().unwrap())
        );
        assert_eq!(
            mapped(&v6("2002:102:304::1")),
            Some("::ffff:1.2.3.4".parse().unwrap())
        );
        assert_eq!(mapped(&v6("2a01::1")), Some("2a01::1".parse().unwrap()));
        assert_eq!(mapped(&v4("10.0.0.1")), None);
        assert_eq!(mapped(&NetAddr::new(Network::Onion, &[1; 32])), None);
    }

    #[test]
    fn reads_v2_addresses() {
        let read = |bytes: &[u8]| NetAddr::read_v2(&mut Reader::new(bytes));
        assert_eq!(read(&[1, 4, 1, 2, 3, 4]).unwrap(), v4("1.2.3.4"));
        assert!(read(&[1, 5, 1, 2, 3, 4, 5])
            .unwrap_err()
            .contains("length 5"));
        // TORv2 and unknown networks are skipped
        assert!(!read(&[3, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
            .unwrap()
            .is_valid());
        assert!(!read(&[42, 1, 0]).unwrap().is_valid());
        // IPv4 embedded in IPv6 isn't allowed in BIP155
        let mut embedded = vec![2, 16];
        embedded.extend_from_slice(&v6("::ffff:1.2.3.4").addr);
        assert!(!read(&embedded).unwrap().is_valid());
        assert!(read(&[2, 0xfd, 0x01, 0x02])
            .unwrap_err()
            .contains("too long"));
    }

    #[test]
    fn reads_v1_addresses() {
        let read = |s: &str| {
            let ip: std::net::Ipv6Addr = s.parse().unwrap();
            NetAddr::read_v1(&mut Reader::new(&ip.octets())).unwrap()
        };
        assert_eq!(read("::ffff:1.2.3.4"), v4("1.2.3.4"));
        assert_eq!(read("2a01::1"), v6("2a01::1"));
        assert!(!read("fd87:d87e:eb43::1").is_valid());
        assert_eq!(read("fd6b:88c0:8724::1").net_class(), Network::Internal);
    }
}
