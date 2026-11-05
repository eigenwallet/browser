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
async fn an_append_failure_poisons_the_handle() {
    let mut log = ChangeLog::open(&name()).await.expect("open log");
    log.close_for_test();
    assert!(log.append(change(1)).await.is_err());
    assert!(log.append(change(2)).await.is_err());
    assert!(log.records().is_empty());
}
