#![cfg_attr(feature = "strict", deny(warnings))]

use corepc_client::Client;
use log::error;
use std::sync::Arc;
use warp::reply::WithStatus;
use warp::{http::StatusCode, reply, Filter, Rejection, Reply};

pub mod config;
pub mod error;
mod rpc;

fn internal_server_error() -> WithStatus<String> {
    reply::with_status(
        String::from("INTERNAL_SERVER_ERROR"),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
}

fn not_found() -> WithStatus<String> {
    reply::with_status(String::from("NOT_FOUND"), StatusCode::NOT_FOUND)
}

async fn proxy_getrawaddrman(node: &config::Node) -> WithStatus<String> {
    let rpc = match Client::new_with_auth(&node.url, node.auth.clone()) {
        Ok(c) => c,
        Err(e) => {
            error!(
                "Could not create a RPC client for node {}: {:?}",
                node.url, e
            );
            return internal_server_error();
        }
    };
    match rpc::get_raw_addrman(&rpc).await {
        Ok(addrman) => match serde_json::to_string(&addrman) {
            Ok(json) => reply::with_status(json, StatusCode::OK),
            Err(e) => {
                error!(
                    "could not convert get_raw_addrman return value back to JSON: {}",
                    e
                );
                internal_server_error()
            }
        },
        Err(e) => {
            error!("error calling getrawaddrman from Bitcoin Core: {}", e);
            internal_server_error()
        }
    }
}

/// Builds the routes served by the proxy: the static frontend files from
/// `www_path` and, at `/<id or name>`, the `getrawaddrman` RPC response of
/// the configured node with that id or name.
pub fn routes(
    config: config::Config,
) -> impl Filter<Extract = (impl Reply,), Error = Rejection> + Clone {
    let www_path = config.www_path;
    let nodes = Arc::new(config.nodes);

    let proxy = warp::path!(String).then(move |id_or_name: String| {
        let nodes = nodes.clone();
        async move {
            if id_or_name.len() > config::MAX_NAME_LENGTH {
                error!(
                    "A id_or_name with a length of {} was passed while the limit is {} - returning NOT FOUND.",
                    id_or_name.len(), config::MAX_NAME_LENGTH
                );
                return not_found();
            }
            match nodes.get(&id_or_name) {
                Some(node) => proxy_getrawaddrman(node).await,
                None => {
                    error!(
                        "The node with id_or_name='{}' was requested but not found.",
                        id_or_name
                    );
                    not_found()
                }
            }
        }
    });

    let proxy_route = proxy
        .map(|reply| warp::reply::with_header(reply, "Access-Control-Allow-Origin", "*"))
        .with(warp::compression::gzip());

    let static_route = warp::fs::dir(www_path);

    static_route.or(proxy_route)
}
