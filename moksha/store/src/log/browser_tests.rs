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

#[wasm_bindgen_test::wasm_bindgen_test]
async fn records_survive_reopening() {
    moksha_test_storage::install();
    let name = name();
    let mut log = ChangeLog::open(&name).await.expect("open log");
    log.append(change(1)).await.expect("append change");
    log.append(Record::SkippedBlob { blob_id: [7; 32] })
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
async fn a_torn_final_record_is_truncated() {
    moksha_test_storage::install();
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
        log.append(change(1)).await.expect("append first record");
        log.append(change(2)).await.expect("append second record");
        let corrupt = corrupt(&log.bytes());
        assert_eq!(
            log.file
                .append(offset, &corrupt)
                .expect("corrupt first record"),
            corrupt.len(),
            "{case}"
        );
        log.file.flush().await.expect("flush corrupted record");
        drop(log);

        assert!(ChangeLog::open(&name).await.is_err(), "{case}");
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
async fn an_append_failure_poisons_the_handle() {
    moksha_test_storage::install();
    let mut log = ChangeLog::open(&name()).await.expect("open log");
    log.close_for_test();
    assert!(log.append(change(1)).await.is_err());
    assert!(log.append(change(2)).await.is_err());
    assert!(log.records().is_empty());
}
