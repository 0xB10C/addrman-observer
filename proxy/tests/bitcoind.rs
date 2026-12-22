//! Integration tests for the proxy against a real Bitcoin Core node.
//!
//! These start a regtest bitcoind from the path in the BITCOIND_EXE
//! environment variable. They are skipped when it isn't set.

#[allow(dead_code)]
mod common;

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::*;
use corepc_client::{Auth, Client};
use proxy::config::parse_config;
use serde_json::{json, Value};
use warp::http::StatusCode;

const ENVVAR_BITCOIND_EXE: &str = "BITCOIND_EXE";

/// The AS number all addresses are mapped to by `ASMAP_ALL_AS1000`.
const ASMAP_AS: u64 = 1000;
/// An asmap mapping all addresses to AS1000: a single RETURN instruction.
const ASMAP_ALL_AS1000: [u8; 3] = [0x80, 0xcf, 0x01];

/// The fields of a getrawaddrman entry without asmap.
const ENTRY_FIELDS: [&str; 7] = [
    "address",
    "port",
    "network",
    "services",
    "time",
    "source",
    "source_network",
];
/// The additional fields of a getrawaddrman entry with asmap.
const ENTRY_AS_FIELDS: [&str; 2] = ["mapped_as", "source_mapped_as"];

/// A regtest bitcoind process, killed on drop.
struct Bitcoind {
    process: Child,
    datadir: PathBuf,
    rpc_port: u16,
}

impl Bitcoind {
    /// Starts a bitcoind in a fresh datadir for the test `name` with the
    /// `extra_args`. Returns None if BITCOIND_EXE is not set.
    async fn start(name: &str, extra_args: &[&str]) -> Option<Self> {
        let Some(exe) = std::env::var_os(ENVVAR_BITCOIND_EXE) else {
            eprintln!(
                "Skipping the test: set {} to the path of a bitcoind binary to run it.",
                ENVVAR_BITCOIND_EXE
            );
            return None;
        };

        let datadir = test_dir(name);
        let rpc_port = unused_addr().port();
        let process = Command::new(&exe)
            .arg("-regtest")
            .arg(format!("-datadir={}", datadir.display()))
            .arg(format!("-rpcport={}", rpc_port))
            .args([
                "-listen=0",
                "-connect=0",
                "-dnsseed=0",
                "-fixedseeds=0",
                "-printtoconsole=0",
            ])
            .args(extra_args)
            .stdout(Stdio::null())
            .spawn()
            .unwrap_or_else(|e| panic!("could not start bitcoind {:?}: {}", exe, e));

        let mut bitcoind = Bitcoind {
            process,
            datadir,
            rpc_port,
        };
        bitcoind.wait_for_rpc().await;
        Some(bitcoind)
    }

    fn cookie_file(&self) -> PathBuf {
        self.datadir.join("regtest").join(".cookie")
    }

    fn rpc_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.rpc_port)
    }

    fn client(&self) -> Client {
        Client::new_with_auth(&self.rpc_url(), Auth::CookieFile(self.cookie_file())).unwrap()
    }

    /// Waits until the RPC server is up and bitcoind finished starting.
    async fn wait_for_rpc(&mut self) {
        let start = Instant::now();
        loop {
            if let Some(status) = self.process.try_wait().unwrap() {
                panic!(
                    "bitcoind exited with {}, see {}",
                    status,
                    self.datadir.join("regtest").join("debug.log").display()
                );
            }
            if self.cookie_file().exists()
                && self
                    .client()
                    .call::<Value>("getblockcount", &[])
                    .await
                    .is_ok()
            {
                return;
            }
            assert!(
                start.elapsed() < Duration::from_secs(60),
                "bitcoind did not start within 60s"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Adds an address to the new or tried table of the addrman.
    async fn add_peer_address(&self, address: &str, port: u16, tried: bool) {
        let result: Value = self
            .client()
            .call(
                "addpeeraddress",
                &[json!(address), json!(port), json!(tried)],
            )
            .await
            .unwrap();
        assert_eq!(result["success"], true, "adding {}", address);
    }

    /// The getrawaddrman result, queried directly from bitcoind.
    async fn get_raw_addrman(&self) -> Value {
        self.client().call("getrawaddrman", &[]).await.unwrap()
    }
}

impl Drop for Bitcoind {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

/// Fetches /0 from the proxy configured for the node with cookie auth.
async fn proxy_getrawaddrman(bitcoind: &Bitcoind) -> Value {
    let auth = format!(
        r#"rpc_cookie_file = "{}""#,
        bitcoind.cookie_file().display()
    );
    let rpc_addr = format!("127.0.0.1:{}", bitcoind.rpc_port).parse().unwrap();
    let config = parse_config(&config_toml("/nonexistent", rpc_addr, &auth)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_str(&gunzip(response.body())).unwrap()
}

/// Returns the entry for `address` in the `table` of the getrawaddrman
/// result, checking that it has exactly the `fields`.
fn entry<'a>(addrman: &'a Value, table: &str, address: &str, fields: &[&str]) -> &'a Value {
    let entries = addrman[table]
        .as_object()
        .unwrap_or_else(|| panic!("no {} table in {}", table, addrman));
    let (position, entry) = entries
        .iter()
        .find(|(_, entry)| entry["address"] == address)
        .unwrap_or_else(|| panic!("{} not in the {} table: {}", address, table, addrman));

    // The keys are "bucket/position".
    let (bucket, pos) = position.split_once('/').unwrap();
    assert!(bucket.parse::<u32>().is_ok() && pos.parse::<u32>().is_ok());

    let mut actual: Vec<&str> = entry
        .as_object()
        .unwrap()
        .keys()
        .map(|k| k.as_str())
        .collect();
    let mut expected = fields.to_vec();
    actual.sort();
    expected.sort();
    assert_eq!(actual, expected, "fields of {}", address);
    entry
}

/// Adds addresses to the new and tried tables of the node.
async fn add_addresses(bitcoind: &Bitcoind) {
    bitcoind.add_peer_address("1.2.3.4", 8333, false).await;
    bitcoind.add_peer_address("2a01:4f8::1", 18333, false).await;
    bitcoind.add_peer_address("5.6.7.8", 8333, true).await;
}

// The proxy returns the getrawaddrman result of a node without asmap
// unchanged, authenticating with the cookie file.
#[tokio::test(flavor = "multi_thread")]
async fn test_bitcoind_getrawaddrman() {
    let Some(bitcoind) = Bitcoind::start("bitcoind_getrawaddrman", &[]).await else {
        return;
    };
    add_addresses(&bitcoind).await;

    let addrman = proxy_getrawaddrman(&bitcoind).await;
    assert_eq!(addrman, bitcoind.get_raw_addrman().await);

    assert_eq!(addrman["new"].as_object().unwrap().len(), 2);
    assert_eq!(addrman["tried"].as_object().unwrap().len(), 1);

    let ipv4 = entry(&addrman, "new", "1.2.3.4", &ENTRY_FIELDS);
    assert_eq!(ipv4["port"], 8333);
    assert_eq!(ipv4["network"], "ipv4");
    assert!(ipv4["services"].is_u64());
    assert!(ipv4["time"].is_i64());
    assert_eq!(ipv4["source"], "1.2.3.4");
    assert_eq!(ipv4["source_network"], "ipv4");

    let ipv6 = entry(&addrman, "new", "2a01:4f8::1", &ENTRY_FIELDS);
    assert_eq!(ipv6["port"], 18333);
    assert_eq!(ipv6["network"], "ipv6");

    let tried = entry(&addrman, "tried", "5.6.7.8", &ENTRY_FIELDS);
    assert_eq!(tried["network"], "ipv4");
}

// With asmap, the entries have the mapped_as and source_mapped_as fields.
#[tokio::test(flavor = "multi_thread")]
async fn test_bitcoind_getrawaddrman_asmap() {
    let asmap = test_dir("bitcoind_asmap_file").join("asmap.dat");
    std::fs::write(&asmap, ASMAP_ALL_AS1000).unwrap();
    let asmap_arg = format!("-asmap={}", asmap.display());

    let Some(bitcoind) = Bitcoind::start("bitcoind_getrawaddrman_asmap", &[&asmap_arg]).await
    else {
        return;
    };
    // With this asmap all addresses are in the same group, and so in the same
    // bucket of the new table, where they can collide. Add only one address
    // per table, and the tried one first: it passes through the new table.
    bitcoind.add_peer_address("5.6.7.8", 8333, true).await;
    bitcoind.add_peer_address("1.2.3.4", 8333, false).await;

    let addrman = proxy_getrawaddrman(&bitcoind).await;
    assert_eq!(addrman, bitcoind.get_raw_addrman().await);

    let fields: Vec<&str> = ENTRY_FIELDS
        .iter()
        .chain(&ENTRY_AS_FIELDS)
        .copied()
        .collect();
    for (table, address) in [("new", "1.2.3.4"), ("tried", "5.6.7.8")] {
        let entry = entry(&addrman, table, address, &fields);
        assert_eq!(entry["mapped_as"], ASMAP_AS, "{}", address);
        assert_eq!(entry["source_mapped_as"], ASMAP_AS, "{}", address);
    }
}
