//! Bitcoin Core RPC calls that the async corepc-client doesn't implement yet.

use corepc_client::types::v28::GetRawAddrMan;
use corepc_client::{Client, Error};

/// Calls the hidden `getrawaddrman` RPC, which returns all entries of the
/// new and tried tables of the address manager.
pub async fn get_raw_addrman(client: &Client) -> Result<GetRawAddrMan, Error> {
    client.call("getrawaddrman", &[]).await
}
