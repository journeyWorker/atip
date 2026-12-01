//! The fake tool's reservations of idempotency keys, kept in files so that a key outlives the process that reserved it
//! (each CLI request is one process). The rules (scope, fingerprint, replay, conflict, reconciliation) are
//! `atip::idempotency`'s; this is only its [`Store`].

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use atip::idempotency::{Claim, Key, Settled, Store};
use atip::Error;
use serde_json::{json, Value};

const DIR: &str = "keys";

/// Reservations under `keys/`, one pair of files per key:
///
/// - `<key>.json`, the payload fingerprint the key is bound to and the reservation's state, written aside and renamed
///   into place, so a reader sees a whole entry or none;
/// - `<key>.lock`, held under an exclusive file lock by the request that holds the reservation. A repeat waits on the
///   lock, not on a clock, and the system releases it when the holder's process ends. An entry still `running` once its
///   lock is free was left by a holder that ended without settling, an unknown outcome.
#[derive(Debug, Default)]
pub struct FileStore {
    held: Mutex<HashMap<Key, File>>,
}

fn entry_path(key: &Key) -> PathBuf {
    Path::new(DIR).join(format!("{}.json", key.as_str()))
}

fn read(key: &Key) -> Option<Value> {
    std::fs::read_to_string(entry_path(key))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

fn write(key: &Key, entry: &Value) -> std::io::Result<()> {
    let aside = Path::new(DIR).join(format!(".{}.{}", key.as_str(), std::process::id()));
    std::fs::write(&aside, entry.to_string())?;
    std::fs::rename(&aside, entry_path(key))
}

fn internal(error: &std::io::Error) -> Error {
    Error::core("INTERNAL", format!("the idempotency store: {error}"))
}

impl Store for FileStore {
    fn claim(&self, key: &Key, fingerprint: &str) -> Result<Claim, Error> {
        // a key is bound to its payload for good, so another payload is refused without waiting on the holder
        if read(key).is_some_and(|entry| entry["fingerprint"] != fingerprint) {
            return Ok(Claim::Conflict);
        }
        std::fs::create_dir_all(DIR).map_err(|error| internal(&error))?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(Path::new(DIR).join(format!("{}.lock", key.as_str())))
            .map_err(|error| internal(&error))?;
        lock.lock().map_err(|error| internal(&error))?;
        let claim = match read(key) {
            None => Claim::Start,
            Some(entry) if entry["fingerprint"] != fingerprint => Claim::Conflict,
            Some(entry) if entry["state"] == "done" => Claim::Replay(entry["answer"].clone()),
            Some(_) => Claim::Retry,
        };
        if matches!(claim, Claim::Start | Claim::Retry) {
            write(
                key,
                &json!({"fingerprint": fingerprint, "state": "running"}),
            )
            .map_err(|error| internal(&error))?;
            self.held
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .insert(key.clone(), lock);
        }
        Ok(claim)
    }

    fn settle(&self, key: &Key, settled: Settled) {
        let mut entry = read(key).unwrap_or_default();
        match settled {
            Settled::Known(answer) => {
                entry["state"] = json!("done");
                entry["answer"] = answer;
            }
            Settled::Unknown => entry["state"] = json!("unknown"),
        }
        // a settle that cannot be written leaves the entry `running` under a free lock: the next claim reconciles
        let _written = write(key, &entry);
        // dropping the file releases its lock
        self.held
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(key);
    }
}
