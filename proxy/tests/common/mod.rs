//! Helpers shared by the integration tests.

use std::io::Read;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use warp::http::{Response, StatusCode};
use warp::hyper::body::Bytes;
use warp::Filter;

/// A getrawaddrman response of a node with the asmap option set.
pub const GETRAWADDRMAN_FIXTURE: &str = include_str!("../fixtures/getrawaddrman.json");
/// A getrawaddrman response of a node without the asmap option set.
pub const GETRAWADDRMAN_NO_ASMAP_FIXTURE: &str =
    include_str!("../fixtures/getrawaddrman_no_asmap.json");

/// How the mock Bitcoin Core RPC server answers a request.
#[derive(Clone)]
pub enum MockReply {
    /// A successful JSON-RPC response with the given `result`.
    Result(Value),
    /// A JSON-RPC error response, sent with an HTTP 500 like Bitcoin Core does.
    RpcError { code: i32, message: &'static str },
    /// An HTTP 401 with an empty body, as sent on wrong credentials.
    Unauthorized,
}

/// A request received by the mock Bitcoin Core RPC server.
#[derive(Clone, Debug)]
pub struct ReceivedRequest {
    pub authorization: Option<String>,
    pub body: Value,
}

/// A minimal stand-in for the Bitcoin Core JSON-RPC server.
pub struct MockBitcoind {
    pub addr: SocketAddr,
    requests: Arc<Mutex<Vec<ReceivedRequest>>>,
}

impl MockBitcoind {
    /// Starts a mock server on a free port answering all requests with `reply`.
    pub async fn spawn(reply: MockReply) -> Self {
        let requests: Arc<Mutex<Vec<ReceivedRequest>>> = Arc::default();
        let recorded = requests.clone();

        let rpc = warp::post()
            .and(warp::header::optional::<String>("authorization"))
            .and(warp::body::json::<Value>())
            .map(move |authorization: Option<String>, body: Value| {
                let id = body["id"].clone();
                recorded.lock().unwrap().push(ReceivedRequest {
                    authorization,
                    body,
                });
                let (status, body) = match &reply {
                    MockReply::Result(result) => (
                        StatusCode::OK,
                        json!({"result": result, "error": null, "id": id}).to_string(),
                    ),
                    MockReply::RpcError { code, message } => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({
                            "result": null,
                            "error": {"code": code, "message": message},
                            "id": id
                        })
                        .to_string(),
                    ),
                    MockReply::Unauthorized => (StatusCode::UNAUTHORIZED, String::new()),
                };
                Response::builder()
                    .status(status)
                    .header("Content-Type", "application/json")
                    .body(body)
                    .unwrap()
            });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(warp::serve(rpc).incoming(listener).run());

        MockBitcoind { addr, requests }
    }

    /// The requests received so far.
    pub fn requests(&self) -> Vec<ReceivedRequest> {
        self.requests.lock().unwrap().clone()
    }
}

/// Returns an address on localhost that nothing is listening on.
pub fn unused_addr() -> SocketAddr {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap()
}

/// Creates an empty directory for the test with the given (unique) name.
pub fn test_dir(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The proxy configuration for a single node with id 0 and name "alice",
/// with the `auth` lines as RPC authentication.
pub fn config_toml(www_path: &str, rpc: SocketAddr, auth: &str) -> String {
    format!(
        r#"
        address = "127.0.0.1:0"
        www_path = "{www_path}"
        [[nodes]]
        id = 0
        name = "alice"
        rpc_host = "{host}"
        rpc_port = {port}
        {auth}
        "#,
        host = rpc.ip(),
        port = rpc.port(),
    )
}

pub const USERPASS_AUTH: &str = r#"
    rpc_user = "user"
    rpc_password = "pass"
"#;

/// Decompresses the gzip-compressed body of a proxy response.
pub fn gunzip(body: &Bytes) -> String {
    let mut decoded = String::new();
    flate2::read::GzDecoder::new(&body[..])
        .read_to_string(&mut decoded)
        .expect("body should be gzip compressed");
    decoded
}
