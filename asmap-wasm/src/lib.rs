//! AS number, name and country lookups for the addrman-observer frontend,
//! compiled to WebAssembly with wasm-bindgen.
//!
//! The AS numbers are looked up in an asmap file (e.g. `latest_asmap.dat` of
//! bitcoin-core/asmap-data) with the [`asmap`] crate. The AS names and
//! countries come from the dataset embedded in the [`asinfo`] crate.
//!
//! An addrman has tens of thousands of addresses. To not cross the boundary
//! between JavaScript and WebAssembly once per address, [`Asmap::lookup`]
//! looks up many addresses at once.

use std::net::Ipv6Addr;

use wasm_bindgen::prelude::*;

/// The size of an address passed to [`Asmap::lookup`], in bytes.
pub const ADDRESS_SIZE: usize = 16;

/// A validated asmap.
#[wasm_bindgen]
pub struct Asmap {
    inner: asmap::Asmap,
}

impl Asmap {
    fn from_bytes(data: Vec<u8>) -> Result<Asmap, String> {
        let inner = asmap::Asmap::from_bytes(data).map_err(|e| e.to_string())?;
        Ok(Asmap { inner })
    }

    fn lookup_all(&self, addresses: &[u8]) -> Result<Vec<u32>, String> {
        let (chunks, rest) = addresses.as_chunks::<ADDRESS_SIZE>();
        if !rest.is_empty() {
            return Err(format!(
                "the length of the addresses ({}) is not a multiple of {ADDRESS_SIZE}",
                addresses.len()
            ));
        }
        Ok(chunks
            .iter()
            .map(|bytes| self.inner.lookup_v6(Ipv6Addr::from(*bytes)))
            .collect())
    }
}

#[wasm_bindgen]
impl Asmap {
    /// Validates the contents of an asmap file.
    #[wasm_bindgen(constructor)]
    pub fn new(data: Vec<u8>) -> Result<Asmap, JsError> {
        Asmap::from_bytes(data).map_err(|e| JsError::new(&e))
    }

    /// Looks up the AS numbers of the addresses, which are concatenated as
    /// 16 bytes each: IPv6 addresses as they are and IPv4 addresses mapped to
    /// IPv6 (`::ffff:a.b.c.d`), like Bitcoin Core passes them to the asmap.
    /// Returns an AS number per address, 0 for unmapped addresses.
    ///
    /// Bitcoin Core looks up the IPv4 address of a 6to4, Teredo, NAT64 or
    /// SIIT address instead of the IPv6 address (CNetAddr::HasLinkedIPv4()).
    /// The caller has to do that, as only the caller knows the network of an
    /// address, e.g. CJDNS addresses look like IPv6 addresses.
    pub fn lookup(&self, addresses: &[u8]) -> Result<Vec<u32>, JsError> {
        self.lookup_all(addresses).map_err(|e| JsError::new(&e))
    }
}

/// The name and country of an autonomous system.
#[wasm_bindgen(getter_with_clone)]
pub struct AsInfo {
    /// The AS number.
    pub asn: u32,
    /// The short name, e.g. `"LVLT-1"`.
    pub handle: String,
    /// The description, e.g. `"Level 3 Parent LLC"`.
    pub description: String,
    /// The ISO 3166-1 alpha-2 country code, e.g. `"US"`.
    pub country: String,
}

/// Looks up the name and country of an AS. Returns `undefined` for AS numbers
/// that aren't in the embedded dataset.
#[wasm_bindgen(js_name = asInfo)]
pub fn as_info(asn: u32) -> Option<AsInfo> {
    let info = asinfo::lookup(asn)?;
    Some(AsInfo {
        asn: info.asn,
        handle: info.handle.to_string(),
        description: info.description.to_string(),
        country: info.country.as_str().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    // The fixture maps 250.0.0.0/8 to AS1000 and 101.5.0.0/16 to AS5, among
    // others. It's the test asmap of Bitcoin Core (src/test/data/asmap.raw).
    fn fixture() -> Asmap {
        Asmap::from_bytes(std::fs::read("fixtures/asmap.raw").unwrap()).unwrap()
    }

    fn v4(addr: &str) -> [u8; ADDRESS_SIZE] {
        addr.parse::<Ipv4Addr>().unwrap().to_ipv6_mapped().octets()
    }

    fn v6(addr: &str) -> [u8; ADDRESS_SIZE] {
        addr.parse::<Ipv6Addr>().unwrap().octets()
    }

    #[test]
    fn rejects_invalid_asmap() {
        let err = Asmap::from_bytes(vec![0xFF; 64]).err().unwrap();
        assert!(err.contains("validation"), "got: {err}");
    }

    #[test]
    fn looks_up_many_addresses() {
        let map = fixture();
        let addresses = [
            v4("250.1.2.3"),
            v4("101.5.42.7"),
            v4("127.0.0.1"),
            v6("::ffff:250.0.0.1"),
            v6("2001:db8::1"),
        ]
        .concat();
        assert_eq!(
            map.lookup_all(&addresses).unwrap(),
            vec![1000, 5, 0, 1000, 0]
        );
    }

    #[test]
    fn looks_up_no_addresses() {
        assert_eq!(fixture().lookup_all(&[]).unwrap(), Vec::<u32>::new());
    }

    #[test]
    fn rejects_partial_addresses() {
        let err = fixture().lookup_all(&[0; 17]).unwrap_err();
        assert!(err.contains("multiple of 16"), "got: {err}");
    }

    #[test]
    fn as_info_of_known_asns() {
        // the dataset changes with each asinfo release, so compare with it
        // instead of with fixed names
        assert!(asinfo::count() > 10_000);
        for expected in asinfo::iter().step_by(1000) {
            let info = as_info(expected.asn).unwrap();
            assert_eq!(info.asn, expected.asn);
            assert_eq!(info.handle, expected.handle);
            assert_eq!(info.description, expected.description);
            assert_eq!(info.country, expected.country.as_str());
        }
    }

    #[test]
    fn as_info_of_unknown_asn() {
        assert!(as_info(u32::MAX).is_none());
    }
}
