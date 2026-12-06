use super::*;
use crate::document::{Document, DocumentError};
use automerge::transaction::Transactable;
use automerge::{ActorId, AutoCommit, ReadDoc, ROOT};
use futures::{pin_mut, poll};
use uuid::Uuid;
use wasm_bindgen_test::wasm_bindgen_test;

async fn open(name: &str, actor: ActorId) -> Result<Document, DocumentError> {
    Document::open(name, actor, || Ok(())).await
}

async fn temporary(actor: ActorId) -> Result<Document, DocumentError> {
    open(&format!("document-test-{}", Uuid::new_v4()), actor).await
}

#[wasm_bindgen(inline_js = r#"
let values, pending, failing;
export function installStorage() {
  values = new Map(); pending = []; failing = false;
  globalThis.mokshaExtensionStorage = async (operation, key, value) => {
    if (operation === 'get') return values.has(key) ? structuredClone(values.get(key)) : null;
    if (operation === 'remove') { values.delete(key); return null; }
    if (failing) throw new Error('disk full');
    if (key.startsWith('file:') && !(value instanceof Uint8Array))
      throw new Error('File writes must use a typed byte buffer');
    await new Promise(resolve => pending.push(resolve));
    if (failing) throw new Error('disk full');
    values.set(key, structuredClone(value));
    return null;
  };
}
export function releaseStorage() { const resolve = pending.shift(); if (!resolve) throw new Error('no pending write'); resolve(); }
export async function waitStorage() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (pending.length) return;
    await Promise.resolve();
  }
  throw new Error('writer did not reach storage');
}
export function failStorage() { failing = true; }
"#)]
extern "C" {
    #[wasm_bindgen(js_name = installStorage)]
    fn install_storage();
    #[wasm_bindgen(js_name = releaseStorage)]
    fn release_storage();
    #[wasm_bindgen(js_name = waitStorage)]
    async fn wait_storage();
    #[wasm_bindgen(js_name = failStorage)]
    fn fail_storage();
}

struct Backend;
impl Drop for Backend {
    fn drop(&mut self) {
        moksha_test_storage::restore();
    }
}

#[wasm_bindgen_test]
async fn extension_writes_are_serialized_and_a_refused_write_stays_in_memory() {
    install_storage();
    let _backend = Backend;
    let name = format!("extension-contract-{}", Uuid::new_v4());
    let document = open(&name, ActorId::from([1; 16])).await.unwrap();
    {
        let first = document.change_best_effort(|doc| {
            doc.put(ROOT, "first", 1)?;
            Ok(())
        });
        let second = document.change_best_effort(|doc| {
            anyhow::ensure!(
                doc.get(ROOT, "first")?.is_some(),
                "writer did not see prior commit"
            );
            doc.put(ROOT, "second", 2)?;
            Ok(())
        });
        pin_mut!(first, second);
        assert!(poll!(&mut first).is_pending());
        assert!(poll!(&mut second).is_pending());
        assert!(document
            .read(|doc| Ok(doc.get(ROOT, "first")?.is_none()))
            .unwrap());
        assert!(document.log_records().unwrap().is_empty());
        wait_storage().await;
        release_storage();
        first.await.unwrap();
        assert!(poll!(&mut second).is_pending());
        wait_storage().await;
        release_storage();
        second.await.unwrap();
    }
    drop(document);
    let document = open(&name, ActorId::from([1; 16])).await.unwrap();
    assert_eq!(document.log_records().unwrap().len(), 2);
    assert!(document
        .read(|doc| Ok(doc.get(ROOT, "second")?.is_some()))
        .unwrap());
    assert!(document.diagnostics().await.unwrap().durable);
    fail_storage();
    document
        .change_best_effort(|doc| {
            doc.put(ROOT, "unstored", 3)?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(!document.diagnostics().await.unwrap().durable);
    assert!(document
        .read(|doc| Ok(doc.get(ROOT, "unstored")?.is_some()))
        .unwrap());
    drop(document);
    let document = open(&name, ActorId::from([1; 16])).await.unwrap();
    assert_eq!(document.log_records().unwrap().len(), 2);
}

#[wasm_bindgen_test]
async fn cancelling_an_extension_write_finishes_before_resume() {
    install_storage();
    let _backend = Backend;
    let name = format!("extension-cancel-{}", Uuid::new_v4());
    let document = open(&name, ActorId::from([2; 16])).await.unwrap();
    {
        let write = document.change_best_effort(|doc| {
            doc.put(ROOT, "cancelled", 1)?;
            Ok(())
        });
        pin_mut!(write);
        assert!(poll!(&mut write).is_pending());
        wait_storage().await;
    }
    assert!(document
        .read(|doc| Ok(doc.get(ROOT, "cancelled")?.is_none()))
        .unwrap());
    {
        let settled = document.wait_for_writes();
        pin_mut!(settled);
        assert!(poll!(&mut settled).is_pending());
        release_storage();
        settled.await;
        assert!(document
            .read(|doc| Ok(doc.get(ROOT, "cancelled")?.is_some()))
            .unwrap());
        let next = document.change_best_effort(|doc| {
            anyhow::ensure!(
                doc.get(ROOT, "cancelled")?.is_some(),
                "resume missed the accepted write"
            );
            doc.put(ROOT, "resumed", 2)?;
            Ok(())
        });
        pin_mut!(next);
        assert!(poll!(&mut next).is_pending());
        wait_storage().await;
        release_storage();
        next.await.unwrap();
    }
    drop(document);
    let reopened = open(&name, ActorId::from([2; 16])).await.unwrap();
    assert_eq!(reopened.log_records().unwrap().len(), 2);
    assert!(reopened
        .read(|doc| Ok(doc.get(ROOT, "resumed")?.is_some()))
        .unwrap());
}

#[wasm_bindgen_test]
async fn cancelled_remote_changes_and_sync_metadata_finish_durably() {
    install_storage();
    let _backend = Backend;
    let name = format!("extension-receive-{}", Uuid::new_v4());
    let document = open(&name, ActorId::from([3; 16])).await.unwrap();
    let mut source = AutoCommit::new();
    source.put(ROOT, "remote", 1).unwrap();
    source.commit();
    let bytes = source.get_changes(&[])[0].raw_bytes().to_vec();
    {
        let write = document.receive(bytes);
        pin_mut!(write);
        assert!(poll!(&mut write).is_pending());
        wait_storage().await;
    }
    release_storage();
    document.wait_for_writes().await;
    {
        let write = document.skip([7; 32]);
        pin_mut!(write);
        assert!(poll!(&mut write).is_pending());
        wait_storage().await;
    }
    release_storage();
    document.wait_for_writes().await;
    assert!(document.diagnostics().await.unwrap().durable);
    drop(document);
    let reopened = open(&name, ActorId::from([3; 16])).await.unwrap();
    assert!(reopened
        .read(|doc| Ok(doc.get(ROOT, "remote")?.is_some()))
        .unwrap());
    assert_eq!(reopened.log_records().unwrap().len(), 2);
    reopened.skip([7; 32]).await.unwrap();
    assert_eq!(reopened.log_records().unwrap().len(), 2);
}

#[wasm_bindgen_test]
async fn failed_detached_writes_keep_the_document_usable() {
    install_storage();
    let _backend = Backend;
    let document = temporary(ActorId::from([4; 16])).await.unwrap();
    {
        let write = document.change_best_effort(|doc| {
            doc.put(ROOT, "unstored", 1)?;
            Ok(())
        });
        pin_mut!(write);
        assert!(poll!(&mut write).is_pending());
        wait_storage().await;
    }
    fail_storage();
    release_storage();
    document.wait_for_writes().await;
    assert!(!document.diagnostics().await.unwrap().durable);
    assert!(document
        .read(|doc| Ok(doc.get(ROOT, "unstored")?.is_some()))
        .unwrap());
    document
        .change_best_effort(|doc| {
            doc.put(ROOT, "next", 2)?;
            Ok(())
        })
        .await
        .unwrap();
    assert!(!document.diagnostics().await.unwrap().durable);
}
