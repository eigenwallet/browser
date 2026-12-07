use anyhow::Result;
use vergen::EmitBuilder;

fn main() -> Result<()> {
    println!("cargo:rerun-if-env-changed=VERGEN_GIT_SHA");
    if let Ok(sha) = std::env::var("VERGEN_GIT_SHA") {
        anyhow::ensure!(
            sha.len() == 40 && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
            "VERGEN_GIT_SHA must be a 40-character lowercase hex commit hash"
        );
        println!("cargo:rustc-env=VERGEN_GIT_SHA={sha}");
        return Ok(());
    }
    EmitBuilder::builder().git_sha(false).emit()?;
    Ok(())
}
