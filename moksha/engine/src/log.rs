use anyhow::{bail, Context, Result};

const HEADER_LEN: usize = 8;
const CHANGE: u8 = 1;
const BASELINE: u8 = 4;
const SKIPPED_BLOB: u8 = 5;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ChangeRecord {
    pub created_at_ms: i64,
    pub ours: bool,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Record {
    Change(ChangeRecord),
    Baseline,
    SkippedBlob { blob_id: [u8; 32] },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StoredRecord {
    pub id: i64,
    pub record: Record,
}

pub(crate) struct ChangeLog {
    file: File,
    records: Vec<StoredRecord>,
    length: usize,
    poisoned: bool,
}

impl ChangeLog {
    pub(crate) async fn open(name: &str) -> Result<Self> {
        let file = File::open(name).await?;
        let bytes = file
            .read_all()
            .context("Failed to read the Automerge log")?;
        let parsed = parse(&bytes).context("Failed to decode the Automerge log")?;
        if parsed.valid_len != bytes.len() {
            file.truncate(parsed.valid_len)
                .context("Failed to truncate the torn Automerge log tail")?;
            file.flush()
                .await
                .context("Failed to flush the repaired Automerge log")?;
        }

        Ok(Self {
            file,
            records: parsed.records,
            length: parsed.valid_len,
            poisoned: false,
        })
    }

    pub(crate) fn records(&self) -> &[StoredRecord] {
        &self.records
    }

    pub(crate) async fn append(&mut self, record: Record) -> Result<i64> {
        if self.poisoned {
            bail!("This Automerge log handle is poisoned by an earlier failed append");
        }

        let id = i64::try_from(self.length).context("The Automerge log is too large")?;
        let frame = encode(&record)?;
        let new_length = self
            .length
            .checked_add(frame.len())
            .context("The Automerge log length overflowed")?;
        self.poisoned = true;
        let written = self
            .file
            .append(self.length, &frame)
            .context("Failed to append an Automerge log record")?;
        anyhow::ensure!(
            written == frame.len(),
            "The Automerge log wrote {written} of {} bytes",
            frame.len()
        );
        self.file
            .flush()
            .await
            .context("Failed to flush an Automerge log record")?;
        self.poisoned = false;

        self.length = new_length;
        self.records.push(StoredRecord { id, record });

        Ok(id)
    }

    #[cfg(test)]
    fn bytes(&self) -> Vec<u8> {
        self.file.read_all().expect("read test log")
    }

    #[cfg(test)]
    pub(crate) fn close_for_test(&self) {
        self.file.close();
    }
}

struct Parsed {
    records: Vec<StoredRecord>,
    valid_len: usize,
}

fn parse(bytes: &[u8]) -> Result<Parsed> {
    let mut records = Vec::new();
    let mut offset = 0;

    while offset < bytes.len() {
        if bytes.len() - offset < HEADER_LEN {
            break;
        }
        let length = u32::from_le_bytes(bytes[offset..offset + 4].try_into()?) as usize;
        let Some(frame_end) = offset
            .checked_add(HEADER_LEN)
            .and_then(|start| start.checked_add(length))
        else {
            bail!("An Automerge log record length overflowed");
        };
        if frame_end > bytes.len() {
            if valid_frame_exists_anywhere(bytes, offset + HEADER_LEN) {
                bail!("An Automerge log record length is corrupt before a valid later record");
            }
            break;
        }

        let expected_crc = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into()?);
        let body = &bytes[offset + HEADER_LEN..frame_end];
        if crc32fast::hash(body) != expected_crc {
            if valid_frame_exists_after(bytes, frame_end) {
                bail!("An Automerge log record is corrupt before a valid later record");
            }
            break;
        }

        let id = i64::try_from(offset).context("The Automerge log is too large")?;
        records.push(StoredRecord {
            id,
            record: decode(body).with_context(|| format!("Invalid log record at byte {offset}"))?,
        });
        offset = frame_end;
    }

    Ok(Parsed {
        records,
        valid_len: offset,
    })
}

fn valid_frame_exists_after(bytes: &[u8], offset: usize) -> bool {
    valid_frame_at(bytes, offset)
}

fn valid_frame_exists_anywhere(bytes: &[u8], start: usize) -> bool {
    let Some(last) = bytes.len().checked_sub(HEADER_LEN) else {
        return false;
    };
    (start..=last).any(|offset| valid_frame_at(bytes, offset))
}

fn valid_frame_at(bytes: &[u8], offset: usize) -> bool {
    if bytes.len().saturating_sub(offset) < HEADER_LEN {
        return false;
    }
    let Ok(length) = <[u8; 4]>::try_from(&bytes[offset..offset + 4]) else {
        return false;
    };
    let length = u32::from_le_bytes(length) as usize;
    let Some(end) = offset
        .checked_add(HEADER_LEN)
        .and_then(|start| start.checked_add(length))
    else {
        return false;
    };
    if end > bytes.len() {
        return false;
    }
    let Ok(expected) = <[u8; 4]>::try_from(&bytes[offset + 4..offset + 8]) else {
        return false;
    };

    let body = &bytes[offset + HEADER_LEN..end];
    crc32fast::hash(body) == u32::from_le_bytes(expected) && decode(body).is_ok()
}

fn encode(record: &Record) -> Result<Vec<u8>> {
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

    let length = u32::try_from(body.len()).context("An Automerge log record is too large")?;
    let mut frame = Vec::with_capacity(HEADER_LEN + body.len());
    frame.extend_from_slice(&length.to_le_bytes());
    frame.extend_from_slice(&crc32fast::hash(&body).to_le_bytes());
    frame.extend_from_slice(&body);

    Ok(frame)
}

fn decode(body: &[u8]) -> Result<Record> {
    let Some((kind, payload)) = body.split_first() else {
        bail!("An Automerge log record is empty");
    };

    match *kind {
        CHANGE => decode_change(payload),
        BASELINE => {
            anyhow::ensure!(payload.is_empty(), "A baseline record has a payload");
            Ok(Record::Baseline)
        }
        SKIPPED_BLOB => {
            anyhow::ensure!(
                payload.len() == 32,
                "A skipped-blob record has the wrong length"
            );
            Ok(Record::SkippedBlob {
                blob_id: payload.try_into()?,
            })
        }
        other => bail!("Unknown Automerge log record kind {other}"),
    }
}

fn decode_change(payload: &[u8]) -> Result<Record> {
    anyhow::ensure!(payload.len() >= 10, "A change record is too short");
    let created_at_ms = read_i64(payload, 0)?;
    let ours = match payload[8] {
        0 => false,
        1 => true,
        other => bail!("Invalid ours flag {other}"),
    };
    anyhow::ensure!(payload[9] == 0, "A change record has sync cursor metadata");
    let bytes_at = 10;
    anyhow::ensure!(
        payload.len() > bytes_at,
        "A change record has no change bytes"
    );

    Ok(Record::Change(ChangeRecord {
        created_at_ms,
        ours,
        bytes: payload[bytes_at..].to_vec(),
    }))
}

fn read_i64(bytes: &[u8], start: usize) -> Result<i64> {
    let end = start
        .checked_add(8)
        .context("A log field offset overflowed")?;
    Ok(i64::from_le_bytes(
        bytes
            .get(start..end)
            .context("A log record ended inside an integer")?
            .try_into()?,
    ))
}

pub(crate) struct File {
    key: String,
    bytes: std::cell::RefCell<Vec<u8>>,
    closed: std::cell::Cell<bool>,
}

thread_local! {
    static OPEN_EXTENSION_FILES: std::cell::RefCell<std::collections::HashSet<String>> = Default::default();
}

impl File {
    pub(crate) async fn open(name: &str) -> Result<Self> {
        let key = format!("file:{name}");
        anyhow::ensure!(
            OPEN_EXTENSION_FILES.with(|files| files.borrow_mut().insert(key.clone())),
            "The extension file {name} is already open"
        );
        let file = Self {
            key,
            bytes: Default::default(),
            closed: std::cell::Cell::new(false),
        };
        if let Some(bytes) =
            crate::extension_storage::get::<serde_bytes::ByteBuf>(&file.key).await?
        {
            *file.bytes.borrow_mut() = bytes.into_vec();
        }
        Ok(file)
    }

    pub(crate) fn read_all(&self) -> Result<Vec<u8>> {
        self.ensure_open()?;
        Ok(self.bytes.borrow().clone())
    }

    pub(crate) fn append(&self, offset: usize, bytes: &[u8]) -> Result<usize> {
        self.ensure_open()?;
        let end = offset
            .checked_add(bytes.len())
            .context("Extension file size overflow")?;
        let mut buffer = self.bytes.borrow_mut();
        if end > buffer.len() {
            buffer.resize(end, 0);
        }
        buffer[offset..end].copy_from_slice(bytes);
        Ok(bytes.len())
    }

    pub(crate) fn truncate(&self, length: usize) -> Result<()> {
        self.ensure_open()?;
        self.bytes.borrow_mut().resize(length, 0);
        Ok(())
    }

    pub(crate) async fn flush(&self) -> Result<()> {
        self.ensure_open()?;
        let bytes = self.bytes.borrow().clone();
        crate::extension_storage::put(&self.key, serde_bytes::Bytes::new(&bytes)).await
    }

    fn ensure_open(&self) -> Result<()> {
        anyhow::ensure!(!self.closed.get(), "The extension file is closed");
        Ok(())
    }

    #[cfg(test)]
    fn close(&self) {
        self.closed.set(true);
    }
}

impl Drop for File {
    fn drop(&mut self) {
        OPEN_EXTENSION_FILES.with(|files| files.borrow_mut().remove(&self.key));
    }
}

#[cfg(test)]
mod browser_tests {
    use super::*;

    fn name() -> String {
        format!("log-test-{}", uuid::Uuid::new_v4())
    }

    fn change(value: u8) -> Record {
        Record::Change(ChangeRecord {
            created_at_ms: 10,
            ours: true,
            bytes: vec![value],
        })
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn records_survive_reopening() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).await.expect("append change");
        log.append(Record::SkippedBlob { blob_id: [7; 32] })
            .await
            .expect("append skipped blob");
        log.append(Record::Baseline).await.expect("append baseline");
        drop(log);

        let log = ChangeLog::open(&name).await.expect("reopen log");
        assert_eq!(log.records().len(), 3);
        assert_eq!(log.records()[0].record, change(1));
        assert_eq!(
            log.records()[1].record,
            Record::SkippedBlob { blob_id: [7; 32] }
        );
        assert_eq!(log.records()[2].record, Record::Baseline);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn a_torn_final_record_is_truncated() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).await.expect("append complete record");
        let complete = log.bytes().len();
        assert_eq!(
            log.file
                .append(log.length, &[5, 0, 0])
                .expect("write torn tail"),
            3
        );
        log.file.flush().await.expect("flush torn tail");
        drop(log);

        let log = ChangeLog::open(&name).await.expect("repair torn tail");
        assert_eq!(log.records().len(), 1);
        assert_eq!(log.bytes().len(), complete);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn corruption_before_a_valid_record_is_refused() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).await.expect("append first record");
        let second = log.append(change(2)).await.expect("append second record") as usize;
        let corrupt = [log.bytes()[HEADER_LEN] ^ 1];
        assert_eq!(
            log.file
                .append(HEADER_LEN, &corrupt)
                .expect("corrupt first record"),
            1
        );
        log.file.flush().await.expect("flush corrupted record");
        assert!(second > HEADER_LEN);
        drop(log);

        assert!(ChangeLog::open(&name).await.is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn corrupt_length_before_a_valid_record_is_refused() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).await.expect("append first record");
        log.append(change(2)).await.expect("append second record");
        assert_eq!(
            log.file
                .append(0, &u32::MAX.to_le_bytes())
                .expect("corrupt first record length"),
            4
        );
        log.file.flush().await.expect("flush corrupted length");
        drop(log);

        assert!(ChangeLog::open(&name).await.is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn an_append_failure_poisons_the_handle() {
        let mut log = ChangeLog::open(&name()).await.expect("open log");
        log.close_for_test();
        assert!(log.append(change(1)).await.is_err());
        assert!(log.append(change(2)).await.is_err());
        assert!(log.records().is_empty());
    }
}

#[cfg(test)]
mod browser_tests_contract {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires browser storage fixture"]
    async fn extension_storage_contract() {
        fn change(value: u8) -> Record {
            Record::Change(ChangeRecord {
                created_at_ms: 10,
                ours: true,
                bytes: vec![value],
            })
        }

        fn name(case: &str) -> String {
            format!("extension-storage-contract-{case}-{}", uuid::Uuid::new_v4())
        }

        let append_name = name("append");
        let mut log = ChangeLog::open(&append_name)
            .await
            .expect("open extension storage log");
        log.append(change(1))
            .await
            .expect("append first extension storage record");
        let first_len = log.bytes().len();
        drop(log);
        let mut log = ChangeLog::open(&append_name)
            .await
            .expect("reload extension storage log");
        log.append(change(2))
            .await
            .expect("append second extension storage record");
        assert_eq!(log.records().len(), 2);
        assert!(log.bytes().len() > first_len);

        let torn_name = name("torn");
        let mut log = ChangeLog::open(&torn_name)
            .await
            .expect("open extension storage log");
        log.append(change(1))
            .await
            .expect("append complete extension storage record");
        let complete = log.bytes().len();
        assert_eq!(
            log.file
                .append(log.length, &[5, 0, 0])
                .expect("write torn tail"),
            3
        );
        log.file.flush().await.expect("flush torn tail");
        drop(log);
        let log = ChangeLog::open(&torn_name)
            .await
            .expect("repair torn extension storage tail");
        assert_eq!(log.records().len(), 1);
        assert_eq!(log.bytes().len(), complete);

        let corrupt_name = name("corrupt");
        let mut log = ChangeLog::open(&corrupt_name)
            .await
            .expect("open extension storage log");
        log.append(change(1))
            .await
            .expect("append first extension storage record");
        log.append(change(2))
            .await
            .expect("append second extension storage record");
        let corrupt = [log.bytes()[HEADER_LEN] ^ 1];
        assert_eq!(
            log.file
                .append(HEADER_LEN, &corrupt)
                .expect("corrupt first extension storage record"),
            1
        );
        log.file
            .flush()
            .await
            .expect("flush extension storage corruption");
        drop(log);
        assert!(ChangeLog::open(&corrupt_name).await.is_err());

        let mut log = ChangeLog::open(&name("poison"))
            .await
            .expect("open extension storage log");
        log.close_for_test();
        assert!(log.append(change(1)).await.is_err());
        assert!(log.append(change(2)).await.is_err());
    }
}
