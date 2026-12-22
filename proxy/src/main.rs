#![cfg_attr(feature = "strict", deny(warnings))]

use env_logger::Env;
use log::{error, info};
use proxy::config;
use std::process;

#[tokio::main]
async fn main() {
    env_logger::Builder::from_env(Env::default().default_filter_or("info")).init();

    let config: config::Config = match config::load_config() {
        Ok(config) => {
            info!("Configuration loaded");
            config
        }
        Err(e) => {
            error!("Could not load the configuration: {}", e);
            process::exit(1);
        }
    };

    let address = config.address.clone();

    warp::serve(proxy::routes(config)).run(address).await;
}
