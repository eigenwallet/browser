use anyhow::{Context, Result};
use serde::{de::DeserializeOwned, Serialize};
use wasm_bindgen::prelude::*;

pub(crate) fn require_bridge() -> Result<()> {
    let bridge = js_sys::Reflect::get(&js_sys::global(), &"mokshaExtensionStorage".into())
        .map_err(|error| anyhow::anyhow!("Could not inspect extension storage: {error:?}"))?;
    anyhow::ensure!(
        bridge.is_function(),
        "The engine requires extension storage"
    );
    Ok(())
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(catch, js_name = mokshaExtensionStorage)]
    async fn request(operation: &str, key: &str, value: JsValue) -> Result<JsValue, JsValue>;
}

pub(crate) async fn get<T: DeserializeOwned>(key: &str) -> Result<Option<T>> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    let value = request("get", key, JsValue::NULL)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage read failed: {error:?}"))?;
    serde_wasm_bindgen::from_value(value).context("Invalid extension storage value")
}

pub(crate) async fn put<T: Serialize + ?Sized>(key: &str, value: &T) -> Result<()> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    let value = serde_wasm_bindgen::to_value(value)
        .context("Could not serialize extension storage value")?;
    request("set", key, value)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage write failed: {error:?}"))?;
    Ok(())
}

pub(crate) async fn remove(key: &str) -> Result<()> {
    #[cfg(test)]
    crate::test_storage::ensure_installed();
    request("remove", key, JsValue::NULL)
        .await
        .map_err(|error| anyhow::anyhow!("Extension storage removal failed: {error:?}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Document;
    use automerge::{transaction::Transactable, ActorId, ReadDoc, ROOT};
    use futures::{pin_mut, poll};
    use wasm_bindgen_test::wasm_bindgen_test;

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
            crate::test_storage::restore();
        }
    }

    #[wasm_bindgen_test]
    async fn extension_writes_are_serialized_durable_and_fail_closed() {
        install_storage();
        let _backend = Backend;
        let name = format!("extension-contract-{}", uuid::Uuid::new_v4());
        let document = Document::open(&name, ActorId::from([1; 16])).await.unwrap();
        {
            let first = document.change(|doc| {
                doc.put(ROOT, "first", 1)?;
                Ok(())
            });
            let second = document.change(|doc| {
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
        let document = Document::open(&name, ActorId::from([1; 16])).await.unwrap();
        assert_eq!(document.log_records().unwrap().len(), 2);
        assert!(document
            .read(|doc| Ok(doc.get(ROOT, "second")?.is_some()))
            .unwrap());
        fail_storage();
        assert!(document
            .change(|doc| {
                doc.put(ROOT, "lost", 3)?;
                Ok(())
            })
            .await
            .is_err());
        assert!(document.read(|_| Ok(())).is_err());
        drop(document);
        let document = Document::open(&name, ActorId::from([1; 16])).await.unwrap();
        assert_eq!(document.log_records().unwrap().len(), 2);
    }

    #[wasm_bindgen_test]
    async fn cancelling_an_extension_write_finishes_before_resume() {
        install_storage();
        let _backend = Backend;
        let name = format!("extension-cancel-{}", uuid::Uuid::new_v4());
        let document = Document::open(&name, ActorId::from([2; 16])).await.unwrap();
        {
            let write = document.change(|doc| {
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
            settled.await.unwrap();
            assert!(document
                .read(|doc| Ok(doc.get(ROOT, "cancelled")?.is_some()))
                .unwrap());
            let next = document.change(|doc| {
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
        let reopened = Document::open(&name, ActorId::from([2; 16])).await.unwrap();
        assert_eq!(reopened.log_records().unwrap().len(), 2);
        assert!(reopened
            .read(|doc| Ok(doc.get(ROOT, "resumed")?.is_some()))
            .unwrap());
    }

    #[wasm_bindgen_test]
    async fn cancelled_remote_changes_and_sync_metadata_finish_durably() {
        install_storage();
        let _backend = Backend;
        let name = format!("extension-receive-{}", uuid::Uuid::new_v4());
        let document = Document::open(&name, ActorId::from([3; 16])).await.unwrap();
        let mut source = automerge::AutoCommit::new();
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
        document.wait_for_writes().await.unwrap();
        {
            let write = document.skip([7; 32]);
            pin_mut!(write);
            assert!(poll!(&mut write).is_pending());
            wait_storage().await;
        }
        release_storage();
        document.wait_for_writes().await.unwrap();
        drop(document);
        let reopened = Document::open(&name, ActorId::from([3; 16])).await.unwrap();
        assert!(reopened
            .read(|doc| Ok(doc.get(ROOT, "remote")?.is_some()))
            .unwrap());
        assert_eq!(reopened.log_records().unwrap().len(), 2);
        reopened.skip([7; 32]).await.unwrap();
        assert_eq!(reopened.log_records().unwrap().len(), 2);
    }

    #[wasm_bindgen_test]
    async fn failed_detached_writes_still_poison_the_document() {
        install_storage();
        let _backend = Backend;
        let document = Document::temporary(ActorId::from([4; 16])).await.unwrap();
        {
            let write = document.change(|doc| {
                doc.put(ROOT, "lost", 1)?;
                Ok(())
            });
            pin_mut!(write);
            assert!(poll!(&mut write).is_pending());
            wait_storage().await;
        }
        fail_storage();
        release_storage();
        assert!(document.wait_for_writes().await.is_err());
        assert!(document.read(|_| Ok(())).is_err());
        assert!(document.change(|_| Ok(())).await.is_err());
    }
}
