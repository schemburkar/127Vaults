//! Separate server profiles preserve the previous encrypted vault and credentials.
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
fn selected(base: &Path) -> Result<Option<String>, String> {
    let file = match fs::File::open(base.join("selected-server")) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Cannot read selected server profile".into()),
    };
    let mut value = String::new();
    file.take(65)
        .read_to_string(&mut value)
        .map_err(|_| "Invalid server profile selector")?;
    let id = uuid::Uuid::parse_str(&value).map_err(|_| "Invalid server profile selector")?;
    if value != id.to_string() {
        return Err("Invalid server profile selector".into());
    }
    Ok(Some(value))
}
pub fn active(base: &Path) -> Result<PathBuf, String> {
    Ok(selected(base)?.map_or_else(|| base.to_path_buf(), |id| base.join("servers").join(id)))
}
pub fn destination(base: &Path, id: &str) -> Result<PathBuf, String> {
    let id = uuid::Uuid::parse_str(id)
        .map_err(|_| "Invalid installation ID")?
        .to_string();
    let legacy = fs::read_to_string(base.join("trust.conf")).unwrap_or_default();
    if legacy.lines().any(|line| line == format!("server_id={id}")) {
        Ok(base.to_path_buf())
    } else {
        Ok(base.join("servers").join(id))
    }
}
pub fn select(base: &Path, target: &Path) -> Result<(), String> {
    if !target.join("trust.conf").is_file() {
        return Err("Server trust must verify before selecting its profile".into());
    }
    if target == base {
        match fs::remove_file(base.join("selected-server")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("Cannot select previous server profile".into()),
        }
        return Ok(());
    }
    let id = target
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or("Invalid server profile path")?;
    if destination(base, id)? != target {
        return Err("Server profile is outside its expected directory".into());
    }
    let mut file = atomic_write_file::AtomicWriteFile::open(base.join("selected-server"))
        .map_err(|_| "Cannot select server profile")?;
    file.write_all(id.as_bytes())
        .and_then(|()| file.commit())
        .map_err(|_| "Cannot persist server profile selection".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn switching_preserves_and_restores_the_legacy_profile() {
        let base =
            std::env::temp_dir().join(format!("127v-server-profiles-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        let old = uuid::Uuid::new_v4().to_string();
        fs::write(base.join("trust.conf"), format!("server_id={old}\n")).unwrap();
        fs::write(
            base.join("encrypted-vault.fixture"),
            b"preserved encrypted fixture",
        )
        .unwrap();
        let new = uuid::Uuid::new_v4().to_string();
        let next = destination(&base, &new).unwrap();
        assert!(select(&base, &next).is_err());
        fs::create_dir_all(&next).unwrap();
        fs::write(next.join("trust.conf"), format!("server_id={new}\n")).unwrap();
        select(&base, &next).unwrap();
        assert_eq!(active(&base).unwrap(), next);
        assert_eq!(
            fs::read(base.join("encrypted-vault.fixture")).unwrap(),
            b"preserved encrypted fixture"
        );
        assert_eq!(destination(&base, &old).unwrap(), base);
        select(&base, &base).unwrap();
        assert_eq!(active(&base).unwrap(), base);
        fs::write(base.join("selected-server"), "../../outside").unwrap();
        assert!(active(&base).is_err());
        fs::remove_dir_all(base).unwrap();
    }
}
