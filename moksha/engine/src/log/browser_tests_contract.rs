use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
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
