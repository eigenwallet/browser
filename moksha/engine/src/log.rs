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

    pub(crate) fn append(&mut self, record: Record) -> Result<i64> {
        if self.poisoned {
            bail!("This Automerge log handle is poisoned by an earlier failed append");
        }

        let id = i64::try_from(self.length).context("The Automerge log is too large")?;
        let frame = encode(&record)?;
        let new_length = self
            .length
            .checked_add(frame.len())
            .context("The Automerge log length overflowed")?;
        let outcome = self
            .file
            .append(self.length, &frame)
            .context("Failed to append an Automerge log record")
            .and_then(|written| {
                anyhow::ensure!(
                    written == frame.len(),
                    "The Automerge log wrote {written} of {} bytes",
                    frame.len()
                );
                self.file
                    .flush()
                    .context("Failed to flush an Automerge log record")
            });
        if let Err(error) = outcome {
            self.poisoned = true;
            return Err(error);
        }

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
    handle: web_sys::FileSystemSyncAccessHandle,
}

impl File {
    pub(crate) async fn open(name: &str) -> Result<Self> {
        use wasm_bindgen::JsCast;
        use wasm_bindgen_futures::JsFuture;

        let scope = js_sys::global()
            .dyn_into::<web_sys::WorkerGlobalScope>()
            .map_err(|_| anyhow::anyhow!("The engine is not running in a Worker"))?;
        let directory = JsFuture::from(scope.navigator().storage().get_directory())
            .await
            .map_err(js_error)
            .context("Failed to open the origin private filesystem")?
            .dyn_into::<web_sys::FileSystemDirectoryHandle>()
            .map_err(|_| anyhow::anyhow!("OPFS did not return a directory handle"))?;
        let options = web_sys::FileSystemGetFileOptions::new();
        options.set_create(true);
        let file = JsFuture::from(directory.get_file_handle_with_options(name, &options))
            .await
            .map_err(js_error)
            .with_context(|| format!("Failed to open the OPFS file {name}"))?
            .dyn_into::<web_sys::FileSystemFileHandle>()
            .map_err(|_| anyhow::anyhow!("OPFS did not return a file handle for {name}"))?;
        let handle = JsFuture::from(file.create_sync_access_handle())
            .await
            .map_err(js_error)
            .with_context(|| format!("Failed to lock the OPFS file {name}"))?
            .dyn_into::<web_sys::FileSystemSyncAccessHandle>()
            .map_err(|_| anyhow::anyhow!("OPFS did not return a synchronous handle for {name}"))?;

        Ok(Self { handle })
    }

    pub(crate) fn read_all(&self) -> Result<Vec<u8>> {
        let size = usize_from_f64(self.handle.get_size().map_err(js_error)?, "file size")?;
        let mut bytes = vec![0_u8; size];
        let options = web_sys::FileSystemReadWriteOptions::new();
        options.set_at(0.0);
        let read = usize_from_f64(
            self.handle
                .read_with_u8_array_and_options(&mut bytes, &options)
                .map_err(js_error)?,
            "read byte count",
        )?;
        anyhow::ensure!(read == size, "OPFS read {read} of {size} bytes");
        Ok(bytes)
    }

    pub(crate) fn append(&self, offset: usize, bytes: &[u8]) -> Result<usize> {
        let options = web_sys::FileSystemReadWriteOptions::new();
        options.set_at(offset as f64);
        usize_from_f64(
            self.handle
                .write_with_u8_array_and_options(bytes, &options)
                .map_err(js_error)?,
            "write byte count",
        )
    }

    pub(crate) fn truncate(&self, length: usize) -> Result<()> {
        self.handle
            .truncate_with_f64(length as f64)
            .map_err(js_error)
    }

    pub(crate) fn flush(&self) -> Result<()> {
        self.handle.flush().map_err(js_error)
    }

    #[cfg(test)]
    fn close(&self) {
        self.handle.close();
    }
}

impl Drop for File {
    fn drop(&mut self) {
        self.handle.close();
    }
}

fn usize_from_f64(value: f64, what: &str) -> Result<usize> {
    anyhow::ensure!(
        value.is_finite() && value >= 0.0 && value.fract() == 0.0,
        "Invalid {what}: {value}"
    );
    anyhow::ensure!(
        value <= usize::MAX as f64,
        "{what} does not fit in memory: {value}"
    );
    Ok(value as usize)
}

fn js_error(error: wasm_bindgen::JsValue) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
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
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn records_survive_reopening() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).expect("append change");
        log.append(Record::SkippedBlob { blob_id: [7; 32] })
            .expect("append skipped blob");
        log.append(Record::Baseline).expect("append baseline");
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
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn a_torn_final_record_is_truncated() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).expect("append complete record");
        let complete = log.bytes().len();
        assert_eq!(
            log.file
                .append(log.length, &[5, 0, 0])
                .expect("write torn tail"),
            3
        );
        log.file.flush().expect("flush torn tail");
        drop(log);

        let log = ChangeLog::open(&name).await.expect("repair torn tail");
        assert_eq!(log.records().len(), 1);
        assert_eq!(log.bytes().len(), complete);
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn corruption_before_a_valid_record_is_refused() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).expect("append first record");
        let second = log.append(change(2)).expect("append second record") as usize;
        let corrupt = [log.bytes()[HEADER_LEN] ^ 1];
        assert_eq!(
            log.file
                .append(HEADER_LEN, &corrupt)
                .expect("corrupt first record"),
            1
        );
        log.file.flush().expect("flush corrupted record");
        assert!(second > HEADER_LEN);
        drop(log);

        assert!(ChangeLog::open(&name).await.is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn corrupt_length_before_a_valid_record_is_refused() {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(change(1)).expect("append first record");
        log.append(change(2)).expect("append second record");
        assert_eq!(
            log.file
                .append(0, &u32::MAX.to_le_bytes())
                .expect("corrupt first record length"),
            4
        );
        log.file.flush().expect("flush corrupted length");
        drop(log);

        assert!(ChangeLog::open(&name).await.is_err());
    }

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn an_append_failure_poisons_the_handle() {
        let mut log = ChangeLog::open(&name()).await.expect("open log");
        log.close_for_test();
        assert!(log.append(change(1)).is_err());
        assert!(log.append(change(2)).is_err());
        assert!(log.records().is_empty());
    }
}

#[cfg(test)]
mod browser_tests_contract {
    use super::*;

    #[wasm_bindgen_test::wasm_bindgen_test]
    #[ignore = "requires dedicated browser worker OPFS"]
    async fn opfs_contract() {
        fn change(value: u8) -> Record {
            Record::Change(ChangeRecord {
                created_at_ms: 10,
                ours: true,
                bytes: vec![value],
            })
        }

        fn name(case: &str) -> String {
            format!("opfs-contract-{case}-{}", uuid::Uuid::new_v4())
        }

        let append_name = name("append");
        let mut log = ChangeLog::open(&append_name).await.expect("open OPFS log");
        log.append(change(1)).expect("append first OPFS record");
        let first_len = log.bytes().len();
        drop(log);
        let mut log = ChangeLog::open(&append_name)
            .await
            .expect("reload OPFS log");
        log.append(change(2)).expect("append second OPFS record");
        assert_eq!(log.records().len(), 2);
        assert!(log.bytes().len() > first_len);

        let torn_name = name("torn");
        let mut log = ChangeLog::open(&torn_name).await.expect("open OPFS log");
        log.append(change(1)).expect("append complete OPFS record");
        let complete = log.bytes().len();
        assert_eq!(
            log.file
                .append(log.length, &[5, 0, 0])
                .expect("write torn tail"),
            3
        );
        drop(log);
        let log = ChangeLog::open(&torn_name)
            .await
            .expect("repair torn OPFS tail");
        assert_eq!(log.records().len(), 1);
        assert_eq!(log.bytes().len(), complete);

        let corrupt_name = name("corrupt");
        let mut log = ChangeLog::open(&corrupt_name).await.expect("open OPFS log");
        log.append(change(1)).expect("append first OPFS record");
        log.append(change(2)).expect("append second OPFS record");
        let corrupt = [log.bytes()[HEADER_LEN] ^ 1];
        assert_eq!(
            log.file
                .append(HEADER_LEN, &corrupt)
                .expect("corrupt first OPFS record"),
            1
        );
        log.file.flush().expect("flush OPFS corruption");
        drop(log);
        assert!(ChangeLog::open(&corrupt_name).await.is_err());

        let mut log = ChangeLog::open(&name("poison"))
            .await
            .expect("open OPFS log");
        log.close_for_test();
        assert!(log.append(change(1)).is_err());
        assert!(log.append(change(2)).is_err());
    }
}
