use std::path::PathBuf;

// macOS exposes its temporary directory through /var, a symlink to /private/var.
// Test profiles use the real path to exercise the production symlink checks.
pub(crate) fn temp_dir() -> PathBuf {
    std::fs::canonicalize(std::env::temp_dir()).expect("test temporary directory must resolve")
}
