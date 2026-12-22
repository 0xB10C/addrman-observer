//! Integration tests for the proxy routes. Bitcoin Core is replaced by a mock
//! JSON-RPC server, so these don't need a bitcoind binary.

mod common;

use common::*;
use proxy::config::parse_config;
use serde_json::Value;
use warp::http::StatusCode;

fn fixture() -> Value {
    serde_json::from_str(GETRAWADDRMAN_FIXTURE).unwrap()
}

// The getrawaddrman response of the node is passed on to the client, for
// requests by node id as well as by node name.
#[tokio::test(flavor = "multi_thread")]
async fn test_getrawaddrman_by_id_and_name() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    for path in ["/0", "/alice"] {
        let response = warp::test::request().path(path).reply(&routes).await;
        assert_eq!(response.status(), StatusCode::OK, "path {}", path);
        let addrman: Value = serde_json::from_str(&gunzip(response.body())).unwrap();
        assert_eq!(addrman, fixture(), "path {}", path);
    }

    let requests = bitcoind.requests();
    assert_eq!(requests.len(), 2);
    for request in requests {
        assert_eq!(request.body["method"], "getrawaddrman");
    }
}

// Responses are gzip compressed and may be fetched from any origin.
#[tokio::test(flavor = "multi_thread")]
async fn test_response_headers() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.headers()["content-encoding"], "gzip");
    assert_eq!(response.headers()["access-control-allow-origin"], "*");
}

// rpc_user and rpc_password are sent as HTTP basic auth.
#[tokio::test(flavor = "multi_thread")]
async fn test_userpass_auth() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::OK);
    // base64("user:pass")
    assert_eq!(
        bitcoind.requests()[0].authorization.as_deref(),
        Some("Basic dXNlcjpwYXNz")
    );
}

// The content of the rpc_cookie_file is sent as HTTP basic auth.
#[tokio::test(flavor = "multi_thread")]
async fn test_cookie_auth() {
    let dir = test_dir("cookie_auth");
    let cookie = dir.join(".cookie");
    std::fs::write(&cookie, "__cookie__:secret").unwrap();

    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let auth = format!(r#"rpc_cookie_file = "{}""#, cookie.display());
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, &auth)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::OK);
    // base64("__cookie__:secret")
    assert_eq!(
        bitcoind.requests()[0].authorization.as_deref(),
        Some("Basic X19jb29raWVfXzpzZWNyZXQ=")
    );
}

// Unknown node ids and names are a 404 and don't reach Bitcoin Core.
#[tokio::test(flavor = "multi_thread")]
async fn test_unknown_node() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let too_long = format!("/{}", "a".repeat(proxy::config::MAX_NAME_LENGTH + 1));
    for path in ["/1", "/bob", too_long.as_str()] {
        let response = warp::test::request().path(path).reply(&routes).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "path {}", path);
        assert_eq!(gunzip(response.body()), "NOT_FOUND", "path {}", path);
    }
    assert!(bitcoind.requests().is_empty());
}

// Only single-segment paths are node requests.
#[tokio::test(flavor = "multi_thread")]
async fn test_nested_path() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0/extra").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(bitcoind.requests().is_empty());
}

// An RPC error from Bitcoin Core is a 500 without leaking details.
#[tokio::test(flavor = "multi_thread")]
async fn test_rpc_error() {
    let bitcoind = MockBitcoind::spawn(MockReply::RpcError {
        code: -32601,
        message: "Method not found",
    })
    .await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(gunzip(response.body()), "INTERNAL_SERVER_ERROR");
    assert_eq!(bitcoind.requests().len(), 1);
}

// Rejected RPC credentials are a 500.
#[tokio::test(flavor = "multi_thread")]
async fn test_rpc_unauthorized() {
    let bitcoind = MockBitcoind::spawn(MockReply::Unauthorized).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(gunzip(response.body()), "INTERNAL_SERVER_ERROR");
}

// A response that isn't a getrawaddrman result is a 500.
#[tokio::test(flavor = "multi_thread")]
async fn test_rpc_unexpected_result() {
    let bitcoind = MockBitcoind::spawn(MockReply::Result(Value::from("not an addrman"))).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
}

// An unreachable Bitcoin Core node is a 500.
#[tokio::test(flavor = "multi_thread")]
async fn test_rpc_unreachable() {
    let config = parse_config(&config_toml("/nonexistent", unused_addr(), USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(gunzip(response.body()), "INTERNAL_SERVER_ERROR");
}

// The frontend is served from www_path and takes precedence over node names.
#[tokio::test(flavor = "multi_thread")]
async fn test_static_files() {
    let www = test_dir("static_files");
    std::fs::write(www.join("index.html"), "<html>index</html>").unwrap();
    std::fs::create_dir(www.join("js")).unwrap();
    std::fs::write(www.join("js").join("main.js"), "// main").unwrap();
    // a file named like the node
    std::fs::write(www.join("alice"), "file").unwrap();

    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let config = parse_config(&config_toml(
        www.to_str().unwrap(),
        bitcoind.addr,
        USERPASS_AUTH,
    ))
    .unwrap();
    let routes = proxy::routes(config);

    for (path, content) in [
        ("/", "<html>index</html>"),
        ("/index.html", "<html>index</html>"),
        ("/js/main.js", "// main"),
        ("/alice", "file"),
    ] {
        let response = warp::test::request().path(path).reply(&routes).await;
        assert_eq!(response.status(), StatusCode::OK, "path {}", path);
        assert_eq!(response.body(), content, "path {}", path);
    }
    assert!(bitcoind.requests().is_empty());
}

// A cookie file that disappears after startup, e.g. because Bitcoin Core was
// stopped, is a 500 and doesn't take down the proxy.
#[tokio::test(flavor = "multi_thread")]
async fn test_cookie_file_removed() {
    let dir = test_dir("cookie_file_removed");
    let cookie = dir.join(".cookie");
    std::fs::write(&cookie, "__cookie__:secret").unwrap();

    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture())).await;
    let auth = format!(r#"rpc_cookie_file = "{}""#, cookie.display());
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, &auth)).unwrap();
    let routes = proxy::routes(config);

    std::fs::remove_file(&cookie).unwrap();
    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(gunzip(response.body()), "INTERNAL_SERVER_ERROR");
    assert!(bitcoind.requests().is_empty());

    // works again once the cookie file is back
    std::fs::write(&cookie, "__cookie__:secret").unwrap();
    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::OK);
}

// Without asmap, Bitcoin Core leaves out the mapped_as and source_mapped_as
// fields. The proxy must not add them as null.
#[tokio::test(flavor = "multi_thread")]
async fn test_getrawaddrman_without_asmap() {
    let fixture: Value = serde_json::from_str(GETRAWADDRMAN_NO_ASMAP_FIXTURE).unwrap();
    let bitcoind = MockBitcoind::spawn(MockReply::Result(fixture.clone())).await;
    let config = parse_config(&config_toml("/nonexistent", bitcoind.addr, USERPASS_AUTH)).unwrap();
    let routes = proxy::routes(config);

    let response = warp::test::request().path("/0").reply(&routes).await;
    assert_eq!(response.status(), StatusCode::OK);
    let addrman: Value = serde_json::from_str(&gunzip(response.body())).unwrap();
    assert_eq!(addrman, fixture);
}
