use super::*;

#[wasm_bindgen_test::wasm_bindgen_test]
async fn document_contract() {
    use automerge::{transaction::Transactable, ReadDoc, ROOT};

    fn actor(value: u8) -> ActorId {
        ActorId::from(vec![value; 16])
    }

    let source_name = format!("document-contract-source-{}", uuid::Uuid::new_v4());
    let source = Document::open(&source_name, actor(1))
        .await
        .expect("open source document");
    source
        .change(|document| document.put(ROOT, "first", "one").map_err(Into::into))
        .await
        .expect("write dependency");
    let first_size = source
        .log_records()
        .expect("read source log")
        .iter()
        .map(|record| match &record.record {
            Record::Change(change) => change.bytes.len(),
            _ => 0,
        })
        .sum::<usize>();
    drop(source);

    let source = Document::open(&source_name, actor(1))
        .await
        .expect("reload source document");
    source
        .change(|document| document.put(ROOT, "second", "two").map_err(Into::into))
        .await
        .expect("write dependent change");
    let records = source.log_records().expect("read source log");
    let changes = records
        .iter()
        .filter_map(|record| match &record.record {
            Record::Change(change) => Some(change.bytes.clone()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(records.len(), 2);
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0].len(), first_size);

    let target_name = format!("document-contract-target-{}", uuid::Uuid::new_v4());
    let target = Document::open(&target_name, actor(2))
        .await
        .expect("open target document");
    target
        .change(|document| document.put(ROOT, "target", "three").map_err(Into::into))
        .await
        .expect("write target profile change");
    let target_change = target
        .log_records()
        .expect("read target log")
        .into_iter()
        .find_map(|record| match record.record {
            Record::Change(change) => Some(change.bytes),
            _ => None,
        })
        .expect("target profile change");
    source
        .receive(target_change)
        .await
        .expect("merge target profile into source profile");
    target
        .receive(changes[1].clone())
        .await
        .expect("queue orphan");
    drop(target);
    let target = Document::open(&target_name, actor(2))
        .await
        .expect("reload orphan");
    target
        .receive(changes[0].clone())
        .await
        .expect("apply dependency");
    target
        .read(|document| {
            assert!(document.get(ROOT, "first")?.is_some());
            assert!(document.get(ROOT, "second")?.is_some());
            assert!(document.get(ROOT, "target")?.is_some());
            Ok(())
        })
        .expect("read converged document");
    source
        .read(|document| {
            assert!(document.get(ROOT, "first")?.is_some());
            assert!(document.get(ROOT, "second")?.is_some());
            assert!(document.get(ROOT, "target")?.is_some());
            Ok(())
        })
        .expect("read source profile after convergence");

    let poisoned_name = format!("document-contract-poison-{}", uuid::Uuid::new_v4());
    let poisoned = Document::open(&poisoned_name, actor(3))
        .await
        .expect("open document for append failure");
    poisoned.close_log_for_test();
    assert!(poisoned
        .change(|document| document.put(ROOT, "lost", "change").map_err(Into::into))
        .await
        .is_err());
    assert!(poisoned.read(|_| Ok(())).is_err());
    assert!(poisoned
        .change(|document| document.put(ROOT, "later", "change").map_err(Into::into))
        .await
        .is_err());
}
