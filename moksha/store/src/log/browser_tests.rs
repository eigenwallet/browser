use super::*;
use uuid::Uuid;

fn name() -> String {
    format!("log-test-{}", Uuid::new_v4())
}

fn change(value: u8) -> Record {
    Record::Change(ChangeRecord {
        created_at_ms: 10,
        ours: true,
        bytes: vec![value],
    })
}

async fn stored(name: &str) -> Vec<u8> {
    crate::extension_storage::get::<ByteBuf>(&format!("file:{name}"))
        .await
        .expect("read storage")
        .map(ByteBuf::into_vec)
        .unwrap_or_default()
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn records_survive_reopening() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    log.append(vec![change(1)], Durability::Required)
        .await
        .expect("append change");
    log.append(vec![Record::SkippedBlob { blob_id: [7; 32] }], Durability::Required)
        .await
        .expect("append skipped blob");
    drop(log);

    let log = ChangeLog::open(&name).await.expect("reopen log");
    assert_eq!(log.records().len(), 2);
    assert_eq!(log.records()[0].record, change(1));
    assert_eq!(
        log.records()[1].record,
        Record::SkippedBlob { blob_id: [7; 32] }
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_torn_final_record_is_refused() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    log.append(vec![change(1)], Durability::Required)
        .await
        .expect("append complete record");
    let torn = [stored(&name).await.as_slice(), &[5, 0, 0]].concat();
    log.file.write(&torn).await.expect("write torn tail");
    drop(log);

    let err = ChangeLog::open(&name).await.err().expect("torn log must fail");
    assert!(
        matches!(err, LogError::CorruptRecord { offset, .. } if offset == torn.len() - 3),
        "unexpected error: {err:?}"
    );
    assert_eq!(stored(&name).await, torn, "open must not write");
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn corruption_before_a_valid_record_is_refused() {
    moksha_test_storage::install();
    type Corrupt = fn(&[u8]) -> Vec<u8>;
    let cases: [(&str, usize, Corrupt); 2] = [
        ("a corrupt body", HEADER_LEN, |bytes| {
            vec![bytes[HEADER_LEN] ^ 1]
        }),
        ("a corrupt length", 0, |_| u32::MAX.to_le_bytes().to_vec()),
    ];
    for (case, offset, corrupt) in cases {
        let name = name();
        let mut log = ChangeLog::open(&name).await.expect("open log");
        log.append(vec![change(1)], Durability::Required)
            .await
            .expect("append first record");
        log.append(vec![change(2)], Durability::Required)
            .await
            .expect("append second record");
        let mut bytes = stored(&name).await;
        let corrupt = corrupt(&bytes);
        bytes[offset..offset + corrupt.len()].copy_from_slice(&corrupt);
        log.file.write(&bytes).await.expect("corrupt first record");
        drop(log);

        let err = ChangeLog::open(&name).await.err().expect(case);
        assert!(
            matches!(err, LogError::CorruptRecord { offset: 0, .. }),
            "{case}: unexpected error {err:?}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn opening_an_already_open_file_returns_already_open() {
    moksha_test_storage::install();
    let name = name();
    let _file = File::open(&name).await.expect("open file");
    let err = File::open(&name).await.err().expect("second open must fail");
    assert!(
        matches!(err, LogError::AlreadyOpen { name: ref open_name } if open_name == &name),
        "unexpected error: {err:?}"
    );
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_best_effort_record_stays_in_memory_until_a_later_write() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    moksha_test_storage::fail_writes(1);
    log.append(vec![change(1)], Durability::BestEffort)
        .await
        .expect("keep the record in memory");
    assert_eq!(log.records().len(), 1);
    assert!(!log.is_durable());
    assert_eq!(log.unflushed_bytes(), log.byte_len());
    assert!(log.last_flush_error().is_some());
    assert!(stored(&name).await.is_empty());

    log.flush_if_dirty().await.expect("flush after recovery");
    assert!(log.is_durable());
    assert_eq!(log.unflushed_bytes(), 0);
    assert!(log.last_flush_error().is_none());
    drop(log);

    let log = ChangeLog::open(&name).await.expect("reopen log");
    assert_eq!(log.records().len(), 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_required_record_is_rolled_back_without_poisoning_the_log() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    moksha_test_storage::fail_writes(1);
    let err = log
        .append(vec![change(1)], Durability::Required)
        .await
        .expect_err("required append must fail");
    assert!(
        matches!(err, LogError::Storage(StorageError::WriteFailed { .. })),
        "unexpected error: {err:?}"
    );
    assert!(log.records().is_empty());
    assert_eq!(log.byte_len(), 0);
    assert!(log.is_durable());
    assert!(log.last_flush_error().is_some());

    log.append(vec![change(2)], Durability::Required)
        .await
        .expect("append after the failure");
    assert!(log.last_flush_error().is_none());
    drop(log);

    let log = ChangeLog::open(&name).await.expect("reopen log");
    assert_eq!(log.records().len(), 1);
    assert_eq!(log.records()[0].record, change(2));
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn a_write_that_landed_after_an_error_is_replaced_by_the_next_write() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    moksha_test_storage::land_then_fail_writes(1);
    let err = log
        .append(vec![change(1)], Durability::Required)
        .await
        .expect_err("failed write must return error");
    assert!(
        matches!(err, LogError::Storage(StorageError::WriteFailed { .. })),
        "unexpected error: {err:?}"
    );
    assert!(log.records().is_empty());
    assert!(
        !stored(&name).await.is_empty(),
        "the rejected write landed in storage"
    );

    log.append(vec![change(2)], Durability::Required)
        .await
        .expect("append after the unknown outcome");
    drop(log);

    let log = ChangeLog::open(&name).await.expect("reopen log");
    assert_eq!(log.records().len(), 1);
    assert_eq!(log.records()[0].record, change(2));
}
