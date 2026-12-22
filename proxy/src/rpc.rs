//! Bitcoin Core RPC calls that the async corepc-client doesn't implement yet.

use std::collections::BTreeMap;

use corepc_client::{Client, Error};
use serde::{Deserialize, Serialize};

/// Result of the JSON-RPC method `getrawaddrman`.
///
/// The keys of the tables are "bucket/position".
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct GetRawAddrMan {
    /// Addresses in the "new" table.
    pub new: BTreeMap<String, RawAddrManEntry>,
    /// Addresses in the "tried" table.
    pub tried: BTreeMap<String, RawAddrManEntry>,
}

/// An entry in an address manager table. Part of `getrawaddrman`.
///
/// Same as `corepc_client::types::v28::RawAddrManEntry`, except that the
/// AS fields are left out when serializing an entry without them, like
/// Bitcoin Core does, instead of being serialized as `null`.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct RawAddrManEntry {
    /// The address of the node.
    pub address: String,
    /// Mapped AS (Autonomous System) number at the end of the BGP route to
    /// the peer. Only available if the asmap config option is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mapped_as: Option<u32>,
    /// The port number of the node.
    pub port: u16,
    /// The network (ipv4, ipv6, onion, i2p, cjdns) of the address.
    pub network: String,
    /// The services offered by the node.
    pub services: u64,
    /// The UNIX epoch time when the node was last seen.
    pub time: i64,
    /// The address that relayed the address to us.
    pub source: String,
    /// The network (ipv4, ipv6, onion, i2p, cjdns) of the source address.
    pub source_network: String,
    /// Mapped AS (Autonomous System) number at the end of the BGP route to
    /// the source. Only available if the asmap config option is set.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_mapped_as: Option<u32>,
}

/// Calls the hidden `getrawaddrman` RPC, which returns all entries of the
/// new and tried tables of the address manager.
pub async fn get_raw_addrman(client: &Client) -> Result<GetRawAddrMan, Error> {
    client.call("getrawaddrman", &[]).await
}
