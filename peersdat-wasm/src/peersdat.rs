//! Reads a peers.dat file: Bitcoin Core's serialized address manager
//! (AddrManImpl::Unserialize() in src/addrman.cpp) in the file framing of
//! src/addrdb.cpp (network magic, data, double-SHA256 checksum), and places
//! its entries in the new and tried tables like Core does when it loads the
//! file.

use sha2::{Digest, Sha256};

use crate::netaddr::{NetAddr, Service};
use crate::reader::{write_compact_size, Reader, END_OF_DATA};

pub const NEW_BUCKET_COUNT: usize = 1024;
pub const TRIED_BUCKET_COUNT: usize = 256;
pub const BUCKET_SIZE: usize = 64;
const TRIED_BUCKETS_PER_GROUP: u64 = 8;
const NEW_BUCKETS_PER_SOURCE_GROUP: u64 = 64;
const NEW_BUCKETS_PER_ADDRESS: u8 = 8;

/// AddrManImpl::FILE_FORMAT, the newest format Core (and this) can read.
const FILE_FORMAT: u8 = 4;
/// AddrManImpl::INCOMPATIBILITY_BASE
const INCOMPATIBILITY_BASE: u8 = 32;
// AddrManImpl::Format
const V1_DETERMINISTIC: u8 = 1;
const V2_ASMAP: u8 = 2;
const V3_BIP155: u8 = 3;

// CAddress::DISK_VERSION_IGNORE_MASK and DISK_VERSION_ADDRV2
const DISK_VERSION_IGNORE_MASK: u32 = 0x0007_FFFF;
const DISK_VERSION_ADDRV2: u32 = 1 << 29;

/// The networks by their message start (pchMessageStart in
/// src/kernel/chainparams.cpp). The signet magic is the one of the default
/// signet: a custom signet has another one.
const NETWORKS: [([u8; 4], &str); 5] = [
    ([0xf9, 0xbe, 0xb4, 0xd9], "mainnet"),
    ([0x0b, 0x11, 0x09, 0x07], "testnet3"),
    ([0x1c, 0x16, 0x3f, 0x28], "testnet4"),
    ([0x0a, 0x03, 0xcf, 0x40], "signet"),
    ([0xfa, 0xbf, 0xb5, 0xda], "regtest"),
];

fn sha256d(data: &[u8]) -> [u8; 32] {
    Sha256::digest(Sha256::digest(data)).into()
}

/// HashWriter::GetCheapHash(): the first 8 bytes of the double-SHA256 hash,
/// little endian.
fn cheap_hash(data: &[u8]) -> u64 {
    let hash = sha256d(data);
    u64::from_le_bytes(hash[..8].try_into().expect("8 bytes"))
}

/// Serializes a byte vector, with its length as CompactSize.
fn push_vec(out: &mut Vec<u8>, bytes: &[u8]) {
    write_compact_size(out, bytes.len());
    out.extend_from_slice(bytes);
}

/// AddrInfo::GetTriedBucket()
fn tried_bucket(key: &[u8; 32], service_key: &[u8], group: &[u8]) -> usize {
    let mut data = key.to_vec();
    push_vec(&mut data, service_key);
    let hash1 = cheap_hash(&data);
    let mut data = key.to_vec();
    push_vec(&mut data, group);
    data.extend_from_slice(&(hash1 % TRIED_BUCKETS_PER_GROUP).to_le_bytes());
    (cheap_hash(&data) % TRIED_BUCKET_COUNT as u64) as usize
}

/// AddrInfo::GetNewBucket()
fn new_bucket(key: &[u8; 32], group: &[u8], source_group: &[u8]) -> usize {
    let mut data = key.to_vec();
    push_vec(&mut data, group);
    push_vec(&mut data, source_group);
    let hash1 = cheap_hash(&data);
    let mut data = key.to_vec();
    push_vec(&mut data, source_group);
    data.extend_from_slice(&(hash1 % NEW_BUCKETS_PER_SOURCE_GROUP).to_le_bytes());
    (cheap_hash(&data) % NEW_BUCKET_COUNT as u64) as usize
}

/// AddrInfo::GetBucketPosition()
fn bucket_position(key: &[u8; 32], new: bool, bucket: usize, service_key: &[u8]) -> usize {
    let mut data = key.to_vec();
    data.push(if new { b'N' } else { b'K' });
    data.extend_from_slice(&(bucket as i32).to_le_bytes());
    push_vec(&mut data, service_key);
    (cheap_hash(&data) % BUCKET_SIZE as u64) as usize
}

/// An addrman entry (AddrInfo), as serialized.
#[derive(Clone, Debug)]
pub struct AddrInfo {
    pub service: Service,
    pub time: u32,
    pub services: u64,
    pub source: NetAddr,
    pub last_success: i64,
    pub attempts: i32,
}

impl AddrInfo {
    /// Reads an AddrInfo: a CAddress in the disk format, the source, the last
    /// success and the attempts. `v2` is whether the stream allows BIP155
    /// addresses (format V3_BIP155 or later); the source address is always
    /// in the encoding of the stream.
    fn read(r: &mut Reader, v2: bool) -> Result<AddrInfo, String> {
        let version = r.u32_le()?;
        let use_v2 = match version & !DISK_VERSION_IGNORE_MASK {
            0 => false,
            DISK_VERSION_ADDRV2 if v2 => true,
            _ => {
                return Err(format!(
                    "unsupported CAddress disk format version {version}"
                ))
            }
        };
        let time = r.u32_le()?;
        let services = if use_v2 {
            r.compact_size(false)?
        } else {
            r.u64_le()?
        };
        let addr = if use_v2 {
            NetAddr::read_v2(r)?
        } else {
            NetAddr::read_v1(r)?
        };
        let port = r.u16_be()?;
        let source = if v2 {
            NetAddr::read_v2(r)?
        } else {
            NetAddr::read_v1(r)?
        };
        Ok(AddrInfo {
            service: Service { addr, port },
            time,
            services,
            source,
            last_success: r.i64_le()?,
            attempts: r.i32_le()?,
        })
    }
}

/// Whether the entries were bucketed with an asmap, and if so, whether that
/// asmap was given.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AsmapStatus {
    /// The node didn't use an asmap.
    None,
    /// The node used the given asmap.
    Matched,
    /// The node used an asmap, but none was given.
    Missing,
    /// The node used an asmap, but another one was given.
    Different,
}

impl AsmapStatus {
    pub fn name(self) -> &'static str {
        match self {
            AsmapStatus::None => "none",
            AsmapStatus::Matched => "matched",
            AsmapStatus::Missing => "missing",
            AsmapStatus::Different => "different",
        }
    }
}

/// The addrman of a peers.dat file, with the entries in the new and tried
/// table slots they are in when Core loads the file.
pub struct PeersDat {
    /// The network name, or None for an unknown network magic.
    pub network: Option<&'static str>,
    pub magic: [u8; 4],
    pub format: u8,
    pub lowest_compatible: u8,
    /// The number of new and tried entries in the file.
    pub new_count: usize,
    pub tried_count: usize,
    /// The number of new buckets the file was written with.
    pub new_buckets: i32,
    /// The SHA256 hash of the asmap the node bucketed the entries with, or
    /// None without asmap.
    pub asmap_version: Option<[u8; 32]>,
    pub asmap_status: AsmapStatus,
    pub entries_new: Vec<AddrInfo>,
    pub entries_tried: Vec<AddrInfo>,
    /// The new table slots (bucket * BUCKET_SIZE + position): an index into
    /// entries_new.
    pub new_table: Vec<Option<usize>>,
    /// The tried table slots: an index into entries_tried.
    pub tried_table: Vec<Option<usize>>,
    /// The entries Core drops when it loads the file: invalid addresses and
    /// slot collisions.
    pub lost_new: usize,
    pub lost_tried: usize,
    /// The entries whose bucket depends on the node's asmap, which wasn't
    /// given: they aren't in the tables.
    pub unplaced_new: usize,
    pub unplaced_tried: usize,
    /// The asmap, if it's the one the entries were bucketed with.
    asmap: Option<asmap::Asmap>,
}

impl PeersDat {
    /// The AS number of an address in the node's asmap (0 for unmapped
    /// addresses and without asmap), or None if it depends on an asmap that
    /// wasn't given.
    pub fn mapped_as(&self, addr: &NetAddr) -> Option<u32> {
        let Some(bytes) = addr.asmap_bytes() else {
            return Some(0);
        };
        match (&self.asmap, self.asmap_status) {
            (Some(asmap), _) => Some(asmap.lookup_v6(bytes.into())),
            (None, AsmapStatus::None) => Some(0),
            (None, _) => None,
        }
    }

    /// NetGroupManager::GetGroup() of the node, or None if it depends on an
    /// asmap that wasn't given.
    fn group(&self, addr: &NetAddr) -> Option<Vec<u8>> {
        Some(addr.group(self.mapped_as(addr)?))
    }
}

fn network_of(magic: &[u8]) -> Option<&'static str> {
    NETWORKS
        .iter()
        .find(|(m, _)| m == magic)
        .map(|(_, name)| *name)
}

/// Reads a peers.dat file. If the node bucketed the entries with an asmap,
/// `asmap` should be the content of that asmap file: without it, the tried
/// entries with IPv4 and IPv6 addresses can't be placed.
pub fn read(data: &[u8], asmap: Option<&[u8]>) -> Result<PeersDat, String> {
    if data.len() < 4 {
        return Err("not a peers.dat file: it's too short".to_string());
    }
    let magic: [u8; 4] = data[..4].try_into().expect("4 bytes");
    let network = network_of(&magic);
    let checksum_at_end = data.len() >= 36 && {
        let (body, checksum) = data.split_at(data.len() - 32);
        sha256d(body) == checksum
    };
    if network.is_none() && !checksum_at_end {
        return Err(format!(
            "not a peers.dat file: it doesn't start with the network magic of a known network (it starts with {})",
            hex(&magic)
        ));
    }

    let mut r = Reader::new(data);
    r.bytes(4)?;
    let (mut peers, key, bucket_entries) = match read_addrman(&mut r, magic, network) {
        Ok(read) => read,
        Err(e) if e == END_OF_DATA => {
            return Err(format!(
                "the file is truncated: it ends after {} bytes",
                data.len()
            ))
        }
        Err(e) if checksum_at_end => return Err(format!("can't read the addrman: {e}")),
        Err(e) => return Err(format!("the file is corrupt: {e}")),
    };
    let end = r.position();
    if data.len() < end + 32 {
        return Err(format!(
            "the file is truncated: it ends after {} bytes, before its checksum",
            data.len()
        ));
    }
    if sha256d(&data[..end]) != data[end..end + 32] {
        return Err("the file is corrupt: its checksum doesn't match".to_string());
    }
    if data.len() > end + 32 {
        return Err(format!(
            "the file is corrupt: it has {} unexpected bytes after its checksum",
            data.len() - end - 32
        ));
    }

    if let Some(version) = peers.asmap_version {
        peers.asmap_status = match asmap {
            None => AsmapStatus::Missing,
            Some(asmap) if <[u8; 32]>::from(Sha256::digest(asmap)) != version => {
                AsmapStatus::Different
            }
            Some(asmap) => {
                let asmap = asmap::Asmap::from_bytes(asmap.to_vec())
                    .map_err(|e| format!("the asmap is invalid: {e}"))?;
                peers.asmap = Some(asmap);
                AsmapStatus::Matched
            }
        };
    }
    place_entries(&mut peers, &key, bucket_entries);
    Ok(peers)
}

/// The bucket entries of the new table: (bucket, index into entries_new).
type BucketEntries = Vec<(usize, usize)>;

fn read_addrman(
    r: &mut Reader,
    magic: [u8; 4],
    network: Option<&'static str>,
) -> Result<(PeersDat, [u8; 32], BucketEntries), String> {
    let format = r.u8()?;
    let compat = r.u8()?;
    if compat < INCOMPATIBILITY_BASE {
        return Err(format!(
            "the compat value ({compat}) is lower than the expected minimum value {INCOMPATIBILITY_BASE}"
        ));
    }
    let lowest_compatible = compat - INCOMPATIBILITY_BASE;
    if lowest_compatible > FILE_FORMAT {
        return Err(format!(
            "unsupported format {format}: it's compatible with formats >= {lowest_compatible}, but only formats up to {FILE_FORMAT} are supported"
        ));
    }
    let v2 = format >= V3_BIP155;

    // nKey: it's only used to place the entries, and never shown or exported
    let key = r.array::<32>()?;
    let n_new = r.i32_le()?;
    let n_tried = r.i32_le()?;
    let mut new_buckets = r.i32_le()?;
    if format >= V1_DETERMINISTIC {
        new_buckets ^= 1 << 30;
    }
    let max_new = NEW_BUCKET_COUNT * BUCKET_SIZE;
    if !(0..=max_new as i32).contains(&n_new) {
        return Err(format!("nNew={n_new}, should be in [0, {max_new}]"));
    }
    let max_tried = TRIED_BUCKET_COUNT * BUCKET_SIZE;
    if !(0..=max_tried as i32).contains(&n_tried) {
        return Err(format!("nTried={n_tried}, should be in [0, {max_tried}]"));
    }
    let (n_new, n_tried) = (n_new as usize, n_tried as usize);

    let entries_new = (0..n_new)
        .map(|_| AddrInfo::read(r, v2))
        .collect::<Result<Vec<_>, _>>()?;
    let entries_tried = (0..n_tried)
        .map(|_| AddrInfo::read(r, v2))
        .collect::<Result<Vec<_>, _>>()?;

    let mut bucket_entries: BucketEntries = Vec::new();
    for bucket in 0..new_buckets.max(0) as usize {
        let num_entries = r.i32_le()?;
        for _ in 0..num_entries {
            let index = r.i32_le()?;
            if index >= 0 && (index as usize) < n_new {
                bucket_entries.push((bucket, index as usize));
            }
        }
    }

    let asmap_version = if format >= V2_ASMAP {
        Some(r.array::<32>()?).filter(|v| v.iter().any(|&b| b != 0))
    } else {
        None
    };

    let peers = PeersDat {
        network,
        magic,
        format,
        lowest_compatible,
        new_count: n_new,
        tried_count: n_tried,
        new_buckets,
        asmap_version,
        asmap_status: AsmapStatus::None,
        entries_new,
        entries_tried,
        new_table: vec![None; NEW_BUCKET_COUNT * BUCKET_SIZE],
        tried_table: vec![None; TRIED_BUCKET_COUNT * BUCKET_SIZE],
        lost_new: 0,
        lost_tried: 0,
        unplaced_new: 0,
        unplaced_tried: 0,
        asmap: None,
    };
    Ok((peers, key, bucket_entries))
}

/// Places the entries in the tables like AddrManImpl::Unserialize() does:
/// the tried entries in the slot of their tried bucket, unless it's taken,
/// and the new entries in the buckets they were in, at the position for
/// that bucket. If the file has another number of new buckets, or a slot is
/// taken, a new entry is placed in the bucket for its source instead. The
/// asmap the entries were bucketed with is assumed to be the node's, so
/// that the new table is restored as it was.
fn place_entries(peers: &mut PeersDat, key: &[u8; 32], bucket_entries: BucketEntries) {
    for (i, info) in peers.entries_tried.iter().enumerate() {
        if !info.service.addr.is_valid() {
            peers.lost_tried += 1;
            continue;
        }
        let Some(group) = peers.group(&info.service.addr) else {
            peers.unplaced_tried += 1;
            continue;
        };
        let service_key = info.service.key();
        let bucket = tried_bucket(key, &service_key, &group);
        let slot = bucket * BUCKET_SIZE + bucket_position(key, false, bucket, &service_key);
        if peers.tried_table[slot].is_some() {
            peers.lost_tried += 1;
        } else {
            peers.tried_table[slot] = Some(i);
        }
    }

    let restore = peers.new_buckets == NEW_BUCKET_COUNT as i32;
    let mut ref_counts = vec![0u8; peers.entries_new.len()];
    let mut unplaceable = vec![false; peers.entries_new.len()];
    for (bucket, index) in bucket_entries {
        let info = &peers.entries_new[index];
        if !info.service.addr.is_valid() || ref_counts[index] >= NEW_BUCKETS_PER_ADDRESS {
            continue;
        }
        let service_key = info.service.key();
        let mut slot = None;
        if restore {
            let s = bucket * BUCKET_SIZE + bucket_position(key, true, bucket, &service_key);
            if peers.new_table[s].is_none() {
                slot = Some(s);
            }
        }
        if slot.is_none() {
            let (Some(group), Some(source_group)) =
                (peers.group(&info.service.addr), peers.group(&info.source))
            else {
                unplaceable[index] = true;
                continue;
            };
            let bucket = new_bucket(key, &group, &source_group);
            let s = bucket * BUCKET_SIZE + bucket_position(key, true, bucket, &service_key);
            if peers.new_table[s].is_none() {
                slot = Some(s);
            }
        }
        if let Some(s) = slot {
            peers.new_table[s] = Some(index);
            ref_counts[index] += 1;
        }
    }
    for (index, &count) in ref_counts.iter().enumerate() {
        if count == 0 {
            if unplaceable[index] {
                peers.unplaced_new += 1;
            } else {
                peers.lost_new += 1;
            }
        }
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [7; 32];

    /// A CAddress and source in the pre-BIP155 disk format, as Core wrote
    /// them before format V3_BIP155, with a client version as the version.
    fn v1_entry(ipv4: [u8; 4], port: u16, source: [u8; 4]) -> Vec<u8> {
        let mapped = |ip: [u8; 4]| [&[0u8; 10][..], &[0xFF, 0xFF], &ip].concat();
        let mut out = 200_000u32.to_le_bytes().to_vec();
        out.extend_from_slice(&1_600_000_000u32.to_le_bytes());
        out.extend_from_slice(&9u64.to_le_bytes());
        out.extend_from_slice(&mapped(ipv4));
        out.extend_from_slice(&port.to_be_bytes());
        out.extend_from_slice(&mapped(source));
        out.extend_from_slice(&1_500_000_000i64.to_le_bytes());
        out.extend_from_slice(&2i32.to_le_bytes());
        out
    }

    /// A file of an old format with a new entry in `new_bucket` and a tried
    /// entry.
    fn old_file(format: u8, new_buckets: i32, new_bucket: i32) -> Vec<u8> {
        let mut out = vec![0xf9, 0xbe, 0xb4, 0xd9, format, 32];
        out.extend_from_slice(&KEY);
        out.extend_from_slice(&1i32.to_le_bytes());
        out.extend_from_slice(&1i32.to_le_bytes());
        let stored_buckets = if format >= V1_DETERMINISTIC {
            new_buckets ^ (1 << 30)
        } else {
            new_buckets
        };
        out.extend_from_slice(&stored_buckets.to_le_bytes());
        out.extend(v1_entry([1, 2, 3, 4], 8333, [5, 6, 7, 8]));
        out.extend(v1_entry([9, 9, 9, 9], 8333, [5, 6, 7, 8]));
        for bucket in 0..new_buckets {
            if bucket == new_bucket {
                out.extend_from_slice(&1i32.to_le_bytes());
                out.extend_from_slice(&0i32.to_le_bytes());
            } else {
                out.extend_from_slice(&0i32.to_le_bytes());
            }
        }
        if format >= V2_ASMAP {
            out.extend_from_slice(&[0; 32]);
        }
        let checksum = sha256d(&out);
        out.extend_from_slice(&checksum);
        out
    }

    fn service(ipv4: [u8; 4]) -> Service {
        let entry = v1_entry(ipv4, 8333, [0; 4]);
        let addr = NetAddr::read_v1(&mut Reader::new(&entry[16..32])).unwrap();
        Service { addr, port: 8333 }
    }

    fn slot_of(table: &[Option<usize>]) -> usize {
        table.iter().position(|s| s.is_some()).unwrap()
    }

    #[test]
    fn reads_old_formats() {
        let new_key = service([1, 2, 3, 4]).key();
        let tried = service([9, 9, 9, 9]);
        let tried_bucket = tried_bucket(&KEY, &tried.key(), &tried.addr.group(0));
        let tried_slot =
            tried_bucket * BUCKET_SIZE + bucket_position(&KEY, false, tried_bucket, &tried.key());
        for format in [0, V1_DETERMINISTIC, V2_ASMAP] {
            let peers = read(&old_file(format, 1024, 77), None).unwrap();
            assert_eq!(peers.format, format);
            assert_eq!(peers.network, Some("mainnet"));
            assert_eq!(peers.asmap_status, AsmapStatus::None);
            let entry = &peers.entries_new[0];
            assert_eq!(entry.service.addr.to_string(), "1.2.3.4");
            assert_eq!(entry.source.to_string(), "5.6.7.8");
            assert_eq!((entry.time, entry.services), (1_600_000_000, 9));
            assert_eq!((entry.last_success, entry.attempts), (1_500_000_000, 2));
            // restored to the bucket it was in
            assert_eq!(
                slot_of(&peers.new_table),
                77 * BUCKET_SIZE + bucket_position(&KEY, true, 77, &new_key)
            );
            assert_eq!(slot_of(&peers.tried_table), tried_slot);
        }
    }

    /// With another number of new buckets, the new entries are put in the
    /// bucket of their source, like Core does.
    #[test]
    fn rebuckets_other_bucket_counts() {
        let peers = read(&old_file(V2_ASMAP, 256, 3), None).unwrap();
        let entry = service([1, 2, 3, 4]);
        let source = &peers.entries_new[0].source;
        let bucket = new_bucket(&KEY, &entry.addr.group(0), &source.group(0));
        assert_eq!(
            slot_of(&peers.new_table),
            bucket * BUCKET_SIZE + bucket_position(&KEY, true, bucket, &entry.key())
        );
    }

    #[test]
    fn rejects_v2_addresses_in_old_formats() {
        let mut data = old_file(V2_ASMAP, 1024, 0);
        // the version of the first CAddress, with the ADDRV2 flag
        data[50..54].copy_from_slice(&DISK_VERSION_ADDRV2.to_le_bytes());
        let len = data.len();
        let checksum = sha256d(&data[..len - 32]);
        data[len - 32..].copy_from_slice(&checksum);
        let err = read(&data, None).err().unwrap();
        assert!(
            err.contains("unsupported CAddress disk format version"),
            "{err}"
        );
    }
}
