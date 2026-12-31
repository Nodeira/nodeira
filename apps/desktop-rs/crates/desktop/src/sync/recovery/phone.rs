//! Android Recovery.kt writes big-endian lengths, UTF-8 sync records and
//! immutable originals. The trailing SHA-256 detects interrupted/corrupt copies.
use super::*;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

struct CopyReader {
    input: std::io::BufReader<fs::File>,
    digest: Sha256,
}
impl Read for CopyReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.input.read(buf)?;
        self.digest.update(&buf[..n]);
        Ok(n)
    }
}
impl CopyReader {
    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut buf = [0; N];
        self.read_exact(&mut buf)?;
        Ok(buf)
    }
}

pub(super) fn read(source: &Path, old: Uuid, root: &Path) -> Result<(i64, Vec<Vault>)> {
    let mut input = CopyReader {
        input: std::io::BufReader::new(portable::open(source)?),
        digest: Sha256::new(),
    };
    if &input.fixed::<16>()? != b"NODEIRA-PHONE-1\n"
        || input.fixed::<36>()? != old.to_string().as_bytes()
    {
        return Err("Expected a phone recovery copy from the specified old server".into());
    }
    let cursor = i64::from_be_bytes(input.fixed()?);
    let count = u32::from_be_bytes(input.fixed()?);
    let mut ids = HashSet::new();
    let mut vaults = Vec::new();
    let files = root.join("files");
    fs::create_dir(&files)?;
    for _ in 0..count {
        let len = u32::from_be_bytes(input.fixed()?);
        if len > 8 << 20 {
            return Err("Oversized phone record".into());
        }
        let mut record = vec![0; len as usize];
        input.read_exact(&mut record)?;
        let change: Change = serde_json::from_slice(&record)?;
        if !ids.insert(change.id) || !(0..=cursor).contains(&change.rev) {
            return Err("Duplicate phone record or invalid revision".into());
        }
        install(&mut vaults, &change)?;
        if change.file() {
            let len = i64::from_be_bytes(input.fixed()?);
            if len == -1 && change.rev > 0 {
                continue; // Must be downloaded from the replacement.
            }
            if !(0..=MAX_FILE as i64).contains(&len) {
                return Err("Invalid phone attachment size".into());
            }
            let mut file = fs::File::create_new(files.join(change.id.to_string()))?;
            if std::io::copy(&mut input.by_ref().take(len as u64), &mut file)? != len as u64 {
                return Err("Truncated phone attachment".into());
            }
        }
    }
    let mut expected = [0; 32];
    input.input.read_exact(&mut expected)?;
    if input.digest.finalize()[..] != expected || input.input.read(&mut [0])? != 0 {
        return Err("Invalid phone copy checksum or trailing data".into());
    }
    Store::validate(0, &vaults)?;
    Ok((cursor, vaults))
}
