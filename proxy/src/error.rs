use std::fmt;
use std::net::AddrParseError;
use std::{error, io};

use crate::config::MAX_NAME_LENGTH;

#[derive(Debug)]
pub enum ConfigError {
    CookieFileDoesNotExist,
    NoBitcoinCoreRpcAuth,
    NoNodes,
    NodeNameTooLong,
    DuplicateNodeName(String),
    DuplicateNodeId(u16),
    TomlError(toml::de::Error),
    ReadError(io::Error),
    AddrError(AddrParseError),
}

impl PartialEq for ConfigError {
    fn eq(&self, other: &Self) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            ConfigError::CookieFileDoesNotExist => write!(f, "the .cookie file path set via rpc_cookie_file does not exist"),
            ConfigError::NoBitcoinCoreRpcAuth => write!(f, "please specify a Bitcoin Core RPC .cookie file (option: 'rpc_cookie_file') or a rpc_user and rpc_password"),
            ConfigError::NoNodes => write!(f, "no nodes defined in the configuration"),
            ConfigError::NodeNameTooLong => write!(f, "node name longer than {}", MAX_NAME_LENGTH),
            ConfigError::DuplicateNodeName(name) => write!(f, "duplicate node name '{}'", name),
            ConfigError::DuplicateNodeId(id) => write!(f, "duplicate node id {}", id),
            ConfigError::TomlError(e) => write!(f, "the TOML in the configuration file could not be parsed: {}", e),
            ConfigError::ReadError(e) => write!(f, "the configuration file could not be read: {}", e),
            ConfigError::AddrError(e) => write!(f, "the address could not be parsed: {}", e),
        }
    }
}

impl error::Error for ConfigError {
    fn source(&self) -> Option<&(dyn error::Error + 'static)> {
        match *self {
            ConfigError::NoBitcoinCoreRpcAuth => None,
            ConfigError::CookieFileDoesNotExist => None,
            ConfigError::NoNodes => None,
            ConfigError::NodeNameTooLong => None,
            ConfigError::DuplicateNodeName(_) => None,
            ConfigError::DuplicateNodeId(_) => None,
            ConfigError::TomlError(ref e) => Some(e),
            ConfigError::ReadError(ref e) => Some(e),
            ConfigError::AddrError(ref e) => Some(e),
        }
    }
}

impl From<io::Error> for ConfigError {
    fn from(err: io::Error) -> ConfigError {
        ConfigError::ReadError(err)
    }
}

impl From<toml::de::Error> for ConfigError {
    fn from(err: toml::de::Error) -> ConfigError {
        ConfigError::TomlError(err)
    }
}

impl From<AddrParseError> for ConfigError {
    fn from(err: AddrParseError) -> ConfigError {
        ConfigError::AddrError(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::error::Error;
    use std::str::FromStr;

    // The messages contain the details of the error.
    #[test]
    fn test_display_contains_details() {
        assert!(ConfigError::NodeNameTooLong
            .to_string()
            .contains(&MAX_NAME_LENGTH.to_string()));
        assert!(ConfigError::DuplicateNodeName(String::from("alice"))
            .to_string()
            .contains("'alice'"));
        assert!(ConfigError::DuplicateNodeId(42).to_string().contains("42"));

        let io_error = io::Error::new(io::ErrorKind::NotFound, "no such file");
        assert!(ConfigError::from(io_error)
            .to_string()
            .contains("no such file"));
    }

    // Errors wrapping another error expose it as source.
    #[test]
    fn test_source() {
        let addr_error = std::net::SocketAddr::from_str("invalid").unwrap_err();
        assert!(ConfigError::from(addr_error).source().is_some());
        let io_error = io::Error::other("error");
        assert!(ConfigError::from(io_error).source().is_some());
        let toml_error = toml::from_str::<toml::Table>("{{{").unwrap_err();
        assert!(ConfigError::from(toml_error).source().is_some());

        assert!(ConfigError::NoNodes.source().is_none());
    }

    // Different kinds of errors are not equal.
    #[test]
    fn test_eq_different_kinds() {
        assert_eq!(ConfigError::NoNodes, ConfigError::NoNodes);
        assert_ne!(ConfigError::NoNodes, ConfigError::NoBitcoinCoreRpcAuth);
        assert_ne!(
            ConfigError::NodeNameTooLong,
            ConfigError::CookieFileDoesNotExist
        );
    }
}
