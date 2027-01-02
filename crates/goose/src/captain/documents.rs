use std::path::{Component, Path, PathBuf};

use anyhow::{bail, Result};
use fs_err as fs;

/// The document's path relative to the matter's folder, whether or not it exists yet.
pub(super) fn in_matter(matter: &Path, document: &str) -> Result<PathBuf> {
    if document.trim().is_empty() {
        bail!("A document needs a name");
    }
    let matter = fs::canonicalize(matter)?;
    let resolved = resolve(&matter.join(document))?;
    match resolved.strip_prefix(&matter) {
        Ok(relative) if !relative.as_os_str().is_empty() => Ok(relative.to_path_buf()),
        _ => bail!("{document} is not a document in this matter's folder"),
    }
}

/// Follows links as far as the path exists, so that one document has one path.
fn resolve(path: &Path) -> Result<PathBuf> {
    let mut missing = Vec::new();
    let mut existing = path;
    loop {
        match fs::canonicalize(existing) {
            Ok(mut resolved) => {
                resolved.extend(missing.into_iter().rev());
                return Ok(resolved);
            }
            // A link that leads nowhere would otherwise pass for a new document.
            Err(_) if existing.is_symlink() => bail!("{} is a broken link", path.display()),
            Err(_) => {}
        }
        let (Some(parent), Some(Component::Normal(name))) =
            (existing.parent(), existing.components().next_back())
        else {
            bail!("Could not find {}", path.display());
        };
        missing.push(name);
        existing = parent;
    }
}

/// Also true for a folder and a document in it. File names that differ only in case are
/// one document on macOS and Windows, so they count as one everywhere.
pub(super) fn overlap(one: &Path, other: &Path) -> bool {
    let [one, other] =
        [one, other].map(|path| PathBuf::from(path.to_string_lossy().to_lowercase()));
    one.starts_with(&other) || other.starts_with(&one)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_has_one_path_inside_the_matter() {
        let folder = tempfile::tempdir().unwrap();
        let matter = folder.path().join("matter");
        fs::create_dir_all(matter.join("drafts")).unwrap();
        fs::write(matter.join("claims.docx"), "").unwrap();
        fs::write(folder.path().join("other.docx"), "").unwrap();

        let claims = PathBuf::from("claims.docx");
        assert_eq!(in_matter(&matter, "claims.docx").unwrap(), claims);
        assert_eq!(in_matter(&matter, "drafts/../claims.docx").unwrap(), claims);
        let absolute = matter.join("claims.docx");
        assert_eq!(
            in_matter(&matter, absolute.to_str().unwrap()).unwrap(),
            claims
        );
        assert_eq!(
            in_matter(&matter, "new/reply.docx").unwrap(),
            Path::new("new").join("reply.docx")
        );
        for outside in [
            "../other.docx",
            "../new.docx",
            "new/../../other.docx",
            ".",
            "",
        ] {
            assert!(in_matter(&matter, outside).is_err(), "{outside}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_does_not_lead_out_of_the_matter() {
        let folder = tempfile::tempdir().unwrap();
        let matter = folder.path().join("matter");
        fs::create_dir_all(&matter).unwrap();
        fs::write(folder.path().join("other.docx"), "").unwrap();
        for (target, link) in [("other.docx", "link.docx"), ("gone.docx", "broken.docx")] {
            fs::os::unix::fs::symlink(folder.path().join(target), matter.join(link)).unwrap();
            assert!(in_matter(&matter, link).is_err());
        }
    }

    #[test]
    fn documents_overlap_by_path() {
        let overlaps = |one: &str, other: &str| overlap(Path::new(one), Path::new(other));
        assert!(overlaps("Claims.docx", "claims.docx"));
        assert!(overlaps("drafts", "drafts/claims.docx"));
        assert!(!overlaps("claims.docx", "claims.docx.bak"));
    }
}
