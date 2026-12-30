use crate::extension_storage::StorageError;
use serde_bytes::{ByteBuf, Bytes};
use std::cell::RefCell;
use std::collections::HashSet;

#[derive(Debug, thiserror::Error)]
pub enum LogError {
    #[error("The extension file {name} is already open")]
    AlreadyOpen { name: String },
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("Corrupt Automerge log record at byte {offset}: {reason}")]
    CorruptRecord { offset: usize, reason: String },
    #[error("An Automerge log record is too large")]
    RecordTooLarge,
    #[error("The Automerge log length overflowed")]
    LengthOverflow,
}

const HEADER_LEN: usize = 8;
const CHANGE: u8 = 1;
const BASELINE: u8 = 4;
const SKIPPED_BLOB: u8 = 5;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChangeRecord {
    pub created_at_ms: i64,
    pub ours: bool,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Record {
    Change(ChangeRecord),
    Baseline,
    SkippedBlob { blob_id: [u8; 32] },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredRecord {
    pub id: i64,
    pub record: Record,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Durability {
    BestEffort,
    Required,
}

pub(crate) struct ChangeLog {
    file: File,
    records: Vec<StoredRecord>,
    buffer: Vec<u8>,
    flushed_len: usize,
    last_flush_error: Option<String>,
}

impl ChangeLog {
    pub(crate) async fn open(name: &str) -> Result<Self, LogError> {
        let (file, bytes) = File::open(name).await?;
        let records = parse(&bytes)?;

        Ok(Self {
            file,
            records,
            flushed_len: bytes.len(),
            buffer: bytes,
            last_flush_error: None,
        })
    }

    pub(crate) fn records(&self) -> &[StoredRecord] {
        &self.records
    }

    pub(crate) async fn append(
        &mut self,
        records: Vec<Record>,
        durability: Durability,
    ) -> Result<&[StoredRecord], LogError> {
        let mut candidate = self.buffer.clone();
        let mut stored = Vec::with_capacity(records.len());
        for record in records {
            let id = i64::try_from(candidate.len()).map_err(|_| LogError::LengthOverflow)?;
            candidate.extend_from_slice(&encode(&record)?);
            stored.push(StoredRecord { id, record });
        }
        match self.file.write(&candidate).await {
            Ok(()) => {
                self.flushed_len = candidate.len();
                self.last_flush_error = None;
            }
            Err(error) if durability == Durability::Required => {
                self.last_flush_error = Some(error.to_string());
                return Err(error);
            }
            Err(error) => {
                tracing::warn!(
                    error = %error,
                    "Storage refused Automerge log records; keeping them in memory"
                );
                self.last_flush_error = Some(error.to_string());
            }
        }
        self.buffer = candidate;
        let first = self.records.len();
        self.records.extend(stored);

        Ok(&self.records[first..])
    }

    pub(crate) async fn ensure_durable(&mut self) -> Result<(), LogError> {
        if let Err(error) = self.file.write(&self.buffer).await {
            self.last_flush_error = Some(error.to_string());
            return Err(error);
        }
        self.flushed_len = self.buffer.len();
        self.last_flush_error = None;
        Ok(())
    }

    pub(crate) async fn flush_if_dirty(&mut self) -> Result<(), LogError> {
        if self.is_durable() {
            return Ok(());
        }
        self.ensure_durable().await
    }

    pub(crate) fn is_durable(&self) -> bool {
        self.flushed_len == self.buffer.len()
    }

    pub(crate) fn unflushed_bytes(&self) -> usize {
        self.buffer.len() - self.flushed_len
    }

    pub(crate) fn last_flush_error(&self) -> Option<&str> {
        self.last_flush_error.as_deref()
    }

    pub(crate) fn byte_len(&self) -> usize {
        self.buffer.len()
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<StoredRecord>, LogError> {
    let mut records = Vec::new();
    let mut offset = 0;

    while offset < bytes.len() {
        let corrupt = |reason: &str| LogError::CorruptRecord {
            offset,
            reason: reason.to_owned(),
        };
        if bytes.len() - offset < HEADER_LEN {
            return Err(corrupt("the record header is incomplete"));
        }
        let length = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let Some(frame_end) = offset
            .checked_add(HEADER_LEN)
            .and_then(|start| start.checked_add(length))
        else {
            return Err(corrupt("the record length overflows"));
        };
        if frame_end > bytes.len() {
            return Err(corrupt("the record ends after the log"));
        }

        let expected_crc = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]);
        let body = &bytes[offset + HEADER_LEN..frame_end];
        if crc32fast::hash(body) != expected_crc {
            return Err(corrupt("the record checksum does not match"));
        }

        let id = i64::try_from(offset).map_err(|_| LogError::LengthOverflow)?;
        let record =
            decode(body).map_err(|reason| LogError::CorruptRecord { offset, reason })?;
        records.push(StoredRecord { id, record });
        offset = frame_end;
    }

    Ok(records)
}

fn encode(record: &Record) -> Result<Vec<u8>, LogError> {
    let mut body = Vec::new();
    match record {
        Record::Change(change) => {
            body.push(CHANGE);
            body.extend_from_slice(&change.created_at_ms.to_le_bytes());
            body.push(u8::from(change.ours));
            body.push(0);
            body.extend_from_slice(&change.bytes);
        }
        Record::Baseline => body.push(BASELINE),
        Record::SkippedBlob { blob_id } => {
            body.push(SKIPPED_BLOB);
            body.extend_from_slice(blob_id);
        }
    }

    let length = u32::try_from(body.len()).map_err(|_| LogError::RecordTooLarge)?;
    let mut frame = Vec::with_capacity(HEADER_LEN + body.len());
    frame.extend_from_slice(&length.to_le_bytes());
    frame.extend_from_slice(&crc32fast::hash(&body).to_le_bytes());
    frame.extend_from_slice(&body);

    Ok(frame)
}

fn decode(body: &[u8]) -> Result<Record, String> {
    let Some((kind, payload)) = body.split_first() else {
        return Err("An Automerge log record is empty".to_owned());
    };

    match *kind {
        CHANGE => decode_change(payload),
        BASELINE => {
            if !payload.is_empty() {
                return Err("A baseline record has a payload".to_owned());
            }
            Ok(Record::Baseline)
        }
        SKIPPED_BLOB => {
            let Ok(blob_id) = <[u8; 32]>::try_from(payload) else {
                return Err("A skipped-blob record has the wrong length".to_owned());
            };
            Ok(Record::SkippedBlob { blob_id })
        }
        other => Err(format!("Unknown Automerge log record kind {other}")),
    }
}

fn decode_change(payload: &[u8]) -> Result<Record, String> {
    if payload.len() < 10 {
        return Err("A change record is too short".to_owned());
    }
    let created_at_ms =
        i64::from_le_bytes(payload[..8].try_into().expect("checked payload len >= 10"));
    let ours = match payload[8] {
        0 => false,
        1 => true,
        other => return Err(format!("Invalid ours flag {other}")),
    };
    if payload[9] != 0 {
        return Err("A change record has sync cursor metadata".to_owned());
    }
    let bytes_at = 10;
    if payload.len() <= bytes_at {
        return Err("A change record has no change bytes".to_owned());
    }

    Ok(Record::Change(ChangeRecord {
        created_at_ms,
        ours,
        bytes: payload[bytes_at..].to_vec(),
    }))
}

pub struct File {
    key: String,
}

thread_local! {
    static OPEN_EXTENSION_FILES: RefCell<HashSet<String>> = Default::default();
}

impl File {
    pub async fn open(name: &str) -> Result<(Self, Vec<u8>), LogError> {
        let key = format!("file:{name}");
        if !OPEN_EXTENSION_FILES.with(|files| files.borrow_mut().insert(key.clone())) {
            return Err(LogError::AlreadyOpen {
                name: name.to_owned(),
            });
        }
        let file = Self { key };
        let bytes = crate::extension_storage::get::<ByteBuf>(&file.key)
            .await?
            .map(ByteBuf::into_vec)
            .unwrap_or_default();
        Ok((file, bytes))
    }

    pub async fn write(&self, bytes: &[u8]) -> Result<(), LogError> {
        crate::extension_storage::put(&self.key, Bytes::new(bytes)).await?;
        Ok(())
    }
}

impl Drop for File {
    fn drop(&mut self) {
        OPEN_EXTENSION_FILES.with(|files| files.borrow_mut().remove(&self.key));
    }
}

#[cfg(test)]
mod browser_tests;
