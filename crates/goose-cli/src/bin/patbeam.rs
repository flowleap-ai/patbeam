#![recursion_limit = "256"]

use anyhow::Result;
use goose_cli::cli::cli;

#[cfg(windows)]
fn enable_windows_vt_processing() {
    let _ = console::Term::stdout().features().colors_supported();
    let _ = console::Term::stderr().features().colors_supported();
}

async fn run() -> Result<()> {
    if let Err(e) = goose_cli::logging::setup_logging(None) {
        eprintln!("Warning: Failed to initialize logging: {}", e);
    }

    #[cfg(feature = "online-model-meta")]
    goose::model_catalog::initialize();

    let result = cli().await;

    #[cfg(feature = "otel")]
    if goose::otel::otlp::is_otlp_initialized() {
        goose::otel::otlp::shutdown_otlp();
    }

    result
}

/// Loading a chat in an unoptimized build needs almost all of Tokio's default of 2 MiB,
/// and a thread that runs out stops the whole process.
const STACK_SIZE: usize = 8 * 1024 * 1024;

fn main() -> Result<()> {
    #[cfg(windows)]
    enable_windows_vt_processing();

    let handle = std::thread::Builder::new()
        .name("patbeam-cli-main".to_string())
        .stack_size(STACK_SIZE)
        .spawn(|| {
            let runtime = tokio::runtime::Builder::new_multi_thread()
                .enable_all()
                .thread_stack_size(STACK_SIZE)
                .build()
                .expect("Failed to build Tokio runtime");
            runtime.block_on(run())
        })
        .map_err(|e| anyhow::anyhow!("Failed to spawn patbeam main thread: {}", e))?;

    handle
        .join()
        .map_err(|_| anyhow::anyhow!("patbeam main thread panicked"))?
}
