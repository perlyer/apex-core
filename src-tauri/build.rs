fn main() {
    #[cfg(windows)]
    {
        tauri_build::build();
    }

    #[cfg(not(windows))]
    {
        let target_is_windows = std::env::var("CARGO_CFG_TARGET_OS")
            .map(|v| v == "windows")
            .unwrap_or(false);
        let outcome =
            std::panic::catch_unwind(|| tauri_build::try_build(tauri_build::Attributes::default()));
        match outcome {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                let msg = format!("{err:#}");
                if target_is_windows
                    && (msg.contains("llvm-rc")
                        || msg.contains("windres")
                        || msg.contains("Windows Resource"))
                {
                    println!(
                        "cargo:warning=Skipping Windows .rc resource compilation on non-Windows host ({msg})"
                    );
                } else {
                    panic!("failed to run tauri-build: {msg}");
                }
            }
            Err(payload) => {
                let panic_msg = payload
                    .downcast_ref::<&str>()
                    .map(|s| (*s).to_string())
                    .or_else(|| payload.downcast_ref::<String>().cloned())
                    .unwrap_or_default();
                if target_is_windows
                    && (panic_msg.contains("llvm-rc")
                        || panic_msg.contains("windres")
                        || panic_msg.contains("NotAttempted"))
                {
                    println!(
                        "cargo:warning=Skipping Windows .rc resource compilation on non-Windows host ({panic_msg})"
                    );
                } else {
                    std::panic::resume_unwind(payload);
                }
            }
        }
    }
}
