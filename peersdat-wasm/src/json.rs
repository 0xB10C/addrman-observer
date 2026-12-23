//! Writes the addrman of a peers.dat file as JSON in the format of Bitcoin
//! Core's getrawaddrman RPC (AddrmanEntryToJSON() in src/rpc/net.cpp), with
//! the last success and the attempts of each entry, and the details of the
//! file, but never its key (nKey).

use std::fmt::Write;

use crate::peersdat::{hex, AddrInfo, PeersDat, BUCKET_SIZE};

/// Appends a JSON string. The addresses only have ASCII letters, digits and
/// punctuation, but are escaped anyway.
fn push_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn push_entry(out: &mut String, peers: &PeersDat, info: &AddrInfo) {
    let addr = &info.service.addr;
    out.push_str("{\"address\":");
    push_str(out, &addr.to_string());
    if let Some(asn) = peers.mapped_as(addr).filter(|&asn| asn != 0) {
        let _ = write!(out, ",\"mapped_as\":{asn}");
    }
    let _ = write!(
        out,
        ",\"port\":{},\"services\":{},\"time\":{},\"network\":",
        info.service.port, info.services, info.time
    );
    push_str(out, addr.net_class().name());
    out.push_str(",\"source\":");
    push_str(out, &info.source.to_string());
    out.push_str(",\"source_network\":");
    push_str(out, info.source.net_class().name());
    if let Some(asn) = peers.mapped_as(&info.source).filter(|&asn| asn != 0) {
        let _ = write!(out, ",\"source_mapped_as\":{asn}");
    }
    let _ = write!(
        out,
        ",\"last_success\":{},\"attempts\":{}}}",
        info.last_success, info.attempts
    );
}

fn push_table(out: &mut String, peers: &PeersDat, table: &[Option<usize>], entries: &[AddrInfo]) {
    out.push('{');
    let mut first = true;
    for (slot, index) in table.iter().enumerate() {
        let Some(index) = index else {
            continue;
        };
        if !first {
            out.push(',');
        }
        first = false;
        let _ = write!(out, "\"{}/{}\":", slot / BUCKET_SIZE, slot % BUCKET_SIZE);
        push_entry(out, peers, &entries[*index]);
    }
    out.push('}');
}

/// The addrman as JSON: `new` and `tried` like getrawaddrman, and
/// `peers_dat` with the details of the file.
pub fn to_json(peers: &PeersDat) -> String {
    let mut out = String::with_capacity(200 * (peers.new_count + peers.tried_count) + 1024);
    out.push_str("{\"peers_dat\":{\"network\":");
    match peers.network {
        Some(name) => push_str(&mut out, name),
        None => out.push_str("null"),
    }
    let _ = write!(
        out,
        ",\"magic\":\"{}\",\"format\":{},\"lowest_compatible\":{},\"new_entries\":{},\"tried_entries\":{},\"new_buckets\":{}",
        hex(&peers.magic),
        peers.format,
        peers.lowest_compatible,
        peers.new_count,
        peers.tried_count,
        peers.new_buckets,
    );
    out.push_str(",\"asmap_version\":");
    match peers.asmap_version {
        Some(version) => push_str(&mut out, &hex(&version)),
        None => out.push_str("null"),
    }
    out.push_str(",\"asmap\":");
    push_str(&mut out, peers.asmap_status.name());
    let _ = write!(
        out,
        ",\"lost_new\":{},\"lost_tried\":{},\"unplaced_new\":{},\"unplaced_tried\":{}}}",
        peers.lost_new, peers.lost_tried, peers.unplaced_new, peers.unplaced_tried
    );
    out.push_str(",\"new\":");
    push_table(&mut out, peers, &peers.new_table, &peers.entries_new);
    out.push_str(",\"tried\":");
    push_table(&mut out, peers, &peers.tried_table, &peers.entries_tried);
    out.push('}');
    out
}
