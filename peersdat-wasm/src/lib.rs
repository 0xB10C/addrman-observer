//! Reads Bitcoin Core peers.dat files for the addrman-observer frontend,
//! compiled to WebAssembly with wasm-bindgen.
//!
//! A peers.dat file is Core's serialized address manager. It has the key
//! (nKey) that the buckets and positions of the entries are derived from, so
//! the entries can be placed in the new and tried tables exactly like Core
//! does when it loads the file, see [`peersdat`]. The result is JSON in the
//! format of the getrawaddrman RPC, which the frontend already reads, with
//! the last success and the number of attempts of each entry. The key is
//! never part of it.
//!
//! zstd-compressed files, e.g. the peers.dat snapshots of peer-observer, are
//! decompressed first.

use std::io::Read;

use wasm_bindgen::prelude::*;

mod json;
mod netaddr;
mod peersdat;
mod reader;

const ZSTD_MAGIC: [u8; 4] = [0x28, 0xb5, 0x2f, 0xfd];
/// A peers.dat file is at most a few MB: limit the decompressed size so that
/// a crafted file can't use up the memory.
const MAX_DECOMPRESSED_SIZE: u64 = 64 << 20;

fn decompress_zstd(data: &[u8]) -> Result<Vec<u8>, String> {
    let decoder = ruzstd::decoding::StreamingDecoder::new(data)
        .map_err(|e| format!("can't decompress the zstd file: {e}"))?;
    let mut out = Vec::new();
    decoder
        .take(MAX_DECOMPRESSED_SIZE + 1)
        .read_to_end(&mut out)
        .map_err(|e| format!("can't decompress the zstd file: {e}"))?;
    if out.len() as u64 > MAX_DECOMPRESSED_SIZE {
        return Err(format!(
            "the decompressed file is larger than {} MB, too large for a peers.dat file",
            MAX_DECOMPRESSED_SIZE >> 20
        ));
    }
    Ok(out)
}

/// Reads a peers.dat file, which can be zstd-compressed, and returns its
/// addrman as JSON. See [`peersdat::read`] for the asmap.
pub fn read_peers_dat_json(data: &[u8], asmap: Option<&[u8]>) -> Result<String, String> {
    let decompressed;
    let data = if data.starts_with(&ZSTD_MAGIC) {
        decompressed = decompress_zstd(data)?;
        &decompressed[..]
    } else {
        data
    };
    Ok(json::to_json(&peersdat::read(data, asmap)?))
}

/// Reads a peers.dat file (or a zstd-compressed one) and returns its addrman
/// as JSON: `new` and `tried` in the format of getrawaddrman, with
/// `last_success` and `attempts` for each entry, and `peers_dat` with the
/// details of the file. If the node used an asmap, pass the content of that
/// asmap file to place all tried entries and to get the AS numbers:
/// `peers_dat.asmap` says whether it was needed and matched.
#[wasm_bindgen(js_name = readPeersDat)]
pub fn read_peers_dat(data: &[u8], asmap: Option<Vec<u8>>) -> Result<String, JsError> {
    read_peers_dat_json(data, asmap.as_deref()).map_err(|e| JsError::new(&e))
}
