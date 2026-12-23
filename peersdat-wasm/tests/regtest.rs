//! Compares the addrman read from the peers.dat files in fixtures/ with the
//! getrawaddrman output of the node that wrote them.
//!
//! The fixtures were made with a regtest bitcoind v32.1 with -cjdnsreachable,
//! by adding made-up IPv4, IPv6, Tor, I2P and CJDNS addresses with
//! addpeeraddress, a third of them to the tried table, calling
//! getrawaddrman and stopping the node. For regtest-asmap.dat, the node used
//! fixtures/asmap.raw (Bitcoin Core's src/test/data/asmap.raw) as asmap, and
//! many of the addresses are in the ranges it maps.

use peersdat_wasm::read_peers_dat_json;
use serde_json::{Map, Value};

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("fixtures/{name}")).unwrap()
}

fn read(name: &str, asmap: Option<&[u8]>) -> Value {
    serde_json::from_str(&read_peers_dat_json(&fixture(name), asmap).unwrap()).unwrap()
}

/// The entries of a table without the fields getrawaddrman doesn't have.
fn without_extra_fields(table: &Value) -> Map<String, Value> {
    let mut table = table.as_object().unwrap().clone();
    for entry in table.values_mut() {
        let entry = entry.as_object_mut().unwrap();
        assert!(entry.remove("last_success").unwrap().is_i64());
        assert!(entry.remove("attempts").unwrap().is_i64());
    }
    table
}

fn assert_same_tables(peers: &Value, rpc: &Value) {
    for table in ["new", "tried"] {
        let expected = rpc[table].as_object().unwrap();
        assert!(!expected.is_empty());
        assert_eq!(
            &without_extra_fields(&peers[table]),
            expected,
            "{table} table"
        );
    }
}

#[test]
fn reads_like_getrawaddrman() {
    let rpc: Value = serde_json::from_slice(&fixture("regtest.json")).unwrap();
    let peers = read("regtest.dat", None);
    assert_same_tables(&peers, &rpc);

    let meta = &peers["peers_dat"];
    assert_eq!(meta["network"], "regtest");
    assert_eq!(meta["magic"], "fabfb5da");
    assert_eq!(meta["format"], 4);
    assert_eq!(meta["lowest_compatible"], 4);
    assert_eq!(meta["new_buckets"], 1024);
    assert_eq!(meta["asmap"], "none");
    assert_eq!(meta["asmap_version"], Value::Null);
    for count in ["lost_new", "lost_tried", "unplaced_new", "unplaced_tried"] {
        assert_eq!(meta[count], 0, "{count}");
    }
    assert_eq!(meta["new_entries"], rpc["new"].as_object().unwrap().len());
    assert_eq!(
        meta["tried_entries"],
        rpc["tried"].as_object().unwrap().len()
    );

    // the addresses of all networks are in the fixture
    let networks: std::collections::BTreeSet<&str> = ["new", "tried"]
        .iter()
        .flat_map(|t| rpc[t].as_object().unwrap().values())
        .map(|e| e["network"].as_str().unwrap())
        .collect();
    assert_eq!(
        networks.into_iter().collect::<Vec<_>>(),
        ["cjdns", "i2p", "ipv4", "ipv6", "onion"]
    );

    // addpeeraddress marks the tried addresses as connected (Good())
    for entry in peers["tried"].as_object().unwrap().values() {
        assert!(entry["last_success"].as_i64().unwrap() > 0);
        assert_eq!(entry["attempts"], 0);
    }
    for entry in peers["new"].as_object().unwrap().values() {
        assert_eq!(entry["last_success"], 0);
    }
}

#[test]
fn ignores_an_asmap_if_the_node_used_none() {
    let peers = read("regtest.dat", Some(&fixture("asmap.raw")));
    assert_eq!(peers["peers_dat"]["asmap"], "none");
    assert_same_tables(
        &peers,
        &serde_json::from_slice(&fixture("regtest.json")).unwrap(),
    );
}

#[test]
fn reads_like_getrawaddrman_with_the_asmap() {
    let rpc: Value = serde_json::from_slice(&fixture("regtest-asmap.json")).unwrap();
    let peers = read("regtest-asmap.dat", Some(&fixture("asmap.raw")));
    assert_eq!(peers["peers_dat"]["asmap"], "matched");
    assert_eq!(peers["peers_dat"]["unplaced_tried"], 0);
    // the SHA256 hash of asmap.raw
    assert_eq!(
        peers["peers_dat"]["asmap_version"].as_str().unwrap().len(),
        64
    );
    // with the AS numbers of the asmap
    assert!(rpc["tried"]
        .as_object()
        .unwrap()
        .values()
        .any(|e| e.get("mapped_as").is_some()));
    assert_same_tables(&peers, &rpc);
}

/// Without the asmap of the node, the new entries are still in their slots,
/// as their buckets are stored, but the tried entries with an address that
/// can be mapped aren't placed: their bucket depends on their AS.
#[test]
fn places_what_it_can_without_the_asmap() {
    let rpc: Value = serde_json::from_slice(&fixture("regtest-asmap.json")).unwrap();
    for (asmap, status) in [(None, "missing"), (Some(&[0u8; 8][..]), "different")] {
        let peers = read("regtest-asmap.dat", asmap);
        let meta = &peers["peers_dat"];
        assert_eq!(meta["asmap"], status);

        let mut expected_new = rpc["new"].as_object().unwrap().clone();
        for entry in expected_new.values_mut() {
            let entry = entry.as_object_mut().unwrap();
            entry.remove("mapped_as");
            entry.remove("source_mapped_as");
        }
        assert_eq!(without_extra_fields(&peers["new"]), expected_new);

        let tried = without_extra_fields(&peers["tried"]);
        let expected_tried = rpc["tried"].as_object().unwrap();
        let mappable = |e: &Value| e["network"] == "ipv4" || e["network"] == "ipv6";
        for (slot, entry) in &tried {
            assert!(!mappable(entry));
            assert_eq!(&expected_tried[slot], entry);
        }
        let unplaced = expected_tried.values().filter(|e| mappable(e)).count();
        assert!(unplaced > 0);
        assert_eq!(meta["unplaced_tried"], unplaced);
        assert_eq!(tried.len() + unplaced, expected_tried.len());
    }
}

fn error(data: &[u8]) -> String {
    read_peers_dat_json(data, None).unwrap_err()
}

#[test]
fn rejects_corrupt_files() {
    let data = fixture("regtest.dat");

    let mut flipped = data.clone();
    flipped[2000] ^= 1;
    let err = error(&flipped);
    assert!(err.contains("corrupt"), "{err}");

    for len in [0, 3, 10, 2000, data.len() - 32, data.len() - 1] {
        let err = error(&data[..len]);
        assert!(
            err.contains("truncated") || err.contains("too short"),
            "{len}: {err}"
        );
    }

    let mut longer = data.clone();
    longer.push(0);
    let err = error(&longer);
    assert!(
        err.contains("1 unexpected bytes after its checksum"),
        "{err}"
    );

    let err = error(&fixture("regtest.json"));
    assert!(err.contains("not a peers.dat file"), "{err}");
    let err = error(&fixture("asmap.raw"));
    assert!(err.contains("not a peers.dat file"), "{err}");
}

/// Recomputes the checksum of a modified file.
fn with_checksum(mut data: Vec<u8>) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    let sha256d = |data: &[u8]| -> [u8; 32] { Sha256::digest(Sha256::digest(data)).into() };
    let body = data.len() - 32;
    let checksum = sha256d(&data[..body]);
    data[body..].copy_from_slice(&checksum);
    data
}

#[test]
fn rejects_newer_formats() {
    let mut data = fixture("regtest.dat");
    data[5] = 32 + 5;
    let err = error(&with_checksum(data));
    assert_eq!(
        err,
        "can't read the addrman: unsupported format 4: it's compatible with formats >= 5, but only formats up to 4 are supported"
    );
}

#[test]
fn reads_newer_compatible_formats() {
    let mut data = fixture("regtest.dat");
    data[4] = 5;
    let peers: Value =
        serde_json::from_str(&read_peers_dat_json(&with_checksum(data), None).unwrap()).unwrap();
    assert_eq!(peers["peers_dat"]["format"], 5);
}

#[test]
fn reads_unknown_networks_with_a_valid_checksum() {
    let mut data = fixture("regtest.dat");
    data[..4].copy_from_slice(&[1, 2, 3, 4]);
    let peers: Value =
        serde_json::from_str(&read_peers_dat_json(&with_checksum(data), None).unwrap()).unwrap();
    assert_eq!(peers["peers_dat"]["network"], Value::Null);
    assert_eq!(peers["peers_dat"]["magic"], "01020304");
}

#[test]
fn reads_zstd_compressed_files() {
    // fixtures/regtest.dat compressed with `zstd -19`
    let peers = read("regtest.dat.zst", None);
    assert_same_tables(
        &peers,
        &serde_json::from_slice(&fixture("regtest.json")).unwrap(),
    );
    let err = error(&[0x28, 0xb5, 0x2f, 0xfd, 0, 0, 0]);
    assert!(err.contains("zstd"), "{err}");
}
