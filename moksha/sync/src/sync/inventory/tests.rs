use super::{
    inventory, parse_list, pending_downloads, pending_uploads, remote_blobs, RemoteInventory,
};
use crate::sync::{
    format_blob_id,
    tests::{
        change_bytes, encrypted_id, listed_blob, remote_inventories, stored_change, test_server,
    },
    BlobId,
};
use moksha_store::log::{Record, StoredRecord};
use std::collections::{BTreeMap, BTreeSet};

#[wasm_bindgen_test::wasm_bindgen_test]
fn pending_uploads_are_the_local_blobs_that_each_server_lacks() {
    let key = [14_u8; 32];
    let first = change_bytes(1, "first local");
    let second = change_bytes(2, "second local");
    let first_id = encrypted_id(&key, &first);
    let second_id = encrypted_id(&key, &second);
    let remote_id = encrypted_id(&key, &change_bytes(3, "remote"));
    let [one, two, three] = [test_server(1), test_server(2), test_server(3)];
    let listing = |blobs: &[BlobId]| {
        blobs
            .iter()
            .map(|blob_id| (*blob_id, listed_blob(*blob_id, 10, 40)))
            .collect::<RemoteInventory>()
    };
    let authored = vec![
        stored_change(0, 10, true, first.clone()),
        stored_change(20, 20, true, second.clone()),
    ];
    let per_server = BTreeMap::from([(one, listing(&[first_id])), (two, listing(&[second_id]))]);
    let downloaded = vec![stored_change(0, 10, false, first.clone())];
    let fanout = BTreeMap::from([
        (one, listing(&[first_id])),
        (two, listing(&[])),
        (three, listing(&[])),
    ]);
    let lost = BTreeMap::from([(one, listing(&[]))]);
    let duplicate = vec![
        stored_change(0, 10, true, first.clone()),
        stored_change(100, 20, false, first.clone()),
    ];

    let cases = [
        (
            "a behind device",
            vec![stored_change(0, 10, true, first.clone())],
            BTreeMap::from([(one, listing(&[first_id, remote_id]))]),
            one,
            vec![],
        ),
        (
            "per server, first",
            authored.clone(),
            per_server.clone(),
            one,
            vec![second_id],
        ),
        (
            "per server, second",
            authored,
            per_server,
            two,
            vec![first_id],
        ),
        (
            "download source",
            downloaded.clone(),
            fanout.clone(),
            one,
            vec![],
        ),
        (
            "missing replica two",
            downloaded.clone(),
            fanout.clone(),
            two,
            vec![first_id],
        ),
        (
            "missing replica three",
            downloaded,
            fanout,
            three,
            vec![first_id],
        ),
        (
            "a server lost the blob",
            vec![stored_change(0, 10, true, first.clone())],
            lost.clone(),
            one,
            vec![first_id],
        ),
        ("an identical change", duplicate, lost, one, vec![first_id]),
    ];
    for (case, records, listed, target, expected) in cases {
        let inventory = inventory(&records, &key).expect("build local inventory");
        assert_eq!(
            pending_uploads(target, &listed, &inventory).expect("upload difference"),
            expected,
            "{case}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn pending_downloads_are_the_listed_blobs_that_are_neither_held_nor_skipped() {
    let key = [9_u8; 32];
    let local = change_bytes(1, "local");
    let local_id = encrypted_id(&key, &local);
    let first_remote = encrypted_id(&key, &change_bytes(2, "first remote"));
    let second_remote = encrypted_id(&key, &change_bytes(3, "second remote"));
    let skipped = encrypted_id(&[11_u8; 32], &change_bytes(4, "another document"));
    let [one, two] = [test_server(1), test_server(2)];

    let cases = [
        (
            "a behind device",
            vec![stored_change(0, 10, true, local)],
            BTreeMap::from([(
                one,
                BTreeMap::from([
                    (local_id, listed_blob(local_id, 10, 50)),
                    (first_remote, listed_blob(first_remote, 20, 60)),
                ]),
            )]),
            BTreeSet::from([first_remote]),
        ),
        (
            "the union of the servers",
            vec![],
            BTreeMap::from([
                (
                    one,
                    BTreeMap::from([(first_remote, listed_blob(first_remote, 10, 40))]),
                ),
                (
                    two,
                    BTreeMap::from([(second_remote, listed_blob(second_remote, 20, 50))]),
                ),
            ]),
            BTreeSet::from([first_remote, second_remote]),
        ),
        (
            "a skipped blob",
            vec![StoredRecord {
                id: 0,
                record: Record::SkippedBlob { blob_id: skipped },
            }],
            remote_inventories(one, [(skipped, listed_blob(skipped, 20, 60))]),
            BTreeSet::new(),
        ),
    ];
    for (case, records, listed, expected) in cases {
        let inventory = inventory(&records, &key).expect("build local inventory");
        let downloads = pending_downloads(&listed, &inventory).expect("download difference");
        assert_eq!(
            downloads.into_iter().collect::<BTreeSet<_>>(),
            expected,
            "{case}"
        );
    }
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn server_listings_combine_without_losing_per_server_facts() {
    let blob_id = [8_u8; 32];
    let [one, two] = [test_server(1), test_server(2)];

    let two_timestamps = BTreeMap::from([
        (
            one,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 10, 40))]),
        ),
        (
            two,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 90, 40))]),
        ),
    ]);
    let remote = remote_blobs(&two_timestamps).expect("combine server inventories");
    assert_eq!(remote[&blob_id].sources[&one].created_at_ms, 10);
    assert_eq!(remote[&blob_id].sources[&two].created_at_ms, 90);

    let two_sizes = BTreeMap::from([
        (
            one,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 10, 40))]),
        ),
        (
            two,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 20, 41))]),
        ),
    ]);
    let error = remote_blobs(&two_sizes).expect_err("different sizes must not be resolved");
    assert!(error.to_string().contains("disagree on the encrypted size"));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn listed_blob_ids_are_strict_lowercase_content_addresses() {
    let blob_id = [0xab; 32];
    let encoded = format_blob_id(&blob_id);
    let listed = parse_list(&format!(
        r#"[{{"blob_id":"{encoded}","size":42,"created_at_ms":7}}]"#
    ))
    .expect("parse valid list");

    assert_eq!(listed[&blob_id], listed_blob(blob_id, 7, 42));
    assert!(parse_list(&format!(
        r#"[{{"blob_id":"{}","size":42,"created_at_ms":7}}]"#,
        encoded.to_uppercase()
    ))
    .is_err());
}
