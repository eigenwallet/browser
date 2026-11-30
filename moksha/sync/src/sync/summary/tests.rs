use super::configured_summary;
use crate::sync::{
    crypto::{blob_id, encrypt},
    format_blob_id,
    inventory::inventory,
    tests::{
        change_bytes, encrypted_id, healthy_server, listed_blob, remote_inventories, stored_change,
        test_server,
    },
    RETRY_RECHECK_INTERVAL,
};
use moksha_protocol::{
    SyncLocalState, SyncReplicaCoverage, SyncReplicaState, SyncServerFailure,
    SyncServerFailureReason, SyncStartupTargetState,
};
use moksha_store::log::{Record, StoredRecord};
use std::collections::{BTreeMap, BTreeSet};
use web_time::Instant;

#[wasm_bindgen_test::wasm_bindgen_test]
fn summary_covers_every_transfer_status_and_reports_skips() {
    let key = [8_u8; 32];
    let server = test_server(1);
    let pending_upload = change_bytes(1, "pending upload");
    let uploading = change_bytes(2, "uploading");
    let uploaded = change_bytes(3, "uploaded");
    let downloaded = change_bytes(4, "downloaded");
    let pending_download = change_bytes(5, "pending download");
    let downloading = change_bytes(6, "downloading");
    let skipped = blob_id(&encrypt(&key, &change_bytes(7, "skipped")).expect("encrypt skip"));
    let records = vec![
        stored_change(0, 10, true, pending_upload.clone()),
        stored_change(20, 20, true, uploading.clone()),
        stored_change(40, 30, true, uploaded.clone()),
        stored_change(60, 40, false, downloaded.clone()),
        StoredRecord {
            id: 80,
            record: Record::SkippedBlob { blob_id: skipped },
        },
    ];
    let pending_upload = encrypted_id(&key, &pending_upload);
    let uploading = encrypted_id(&key, &uploading);
    let uploaded = encrypted_id(&key, &uploaded);
    let downloaded = encrypted_id(&key, &downloaded);
    let pending_download = encrypted_id(&key, &pending_download);
    let downloading = encrypted_id(&key, &downloading);
    let listed = remote_inventories(
        server,
        [
            (uploaded, listed_blob(uploaded, 30, 300)),
            (downloaded, listed_blob(downloaded, 40, 400)),
            (pending_download, listed_blob(pending_download, 50, 500)),
            (downloading, listed_blob(downloading, 60, 600)),
            (skipped, listed_blob(skipped, 70, 700)),
        ],
    );
    let local_inventory = inventory(&records, &key).expect("build local inventory");
    let servers = [healthy_server(server, listed[&server].clone(), 100)];
    let summary = configured_summary(
        &local_inventory,
        &servers,
        &BTreeSet::new(),
        &BTreeMap::from([(downloading, server)]),
        &BTreeSet::from([(server, uploading)]),
        Instant::now(),
    )
    .expect("summarize inventory");

    assert_eq!(summary.startup.confirmed_targets, 1);
    assert_eq!(summary.rows.len(), 7);
    let rows = summary
        .rows
        .iter()
        .map(|row| (row.blob_id.clone(), row))
        .collect::<BTreeMap<_, _>>();
    assert!(matches!(
        rows[&format_blob_id(&pending_download)].local,
        SyncLocalState::Missing { source_count: 1 }
    ));
    assert!(matches!(
        rows[&format_blob_id(&downloading)].local,
        SyncLocalState::Downloading {
            source_count: 1,
            ..
        }
    ));
    assert!(matches!(
        rows[&format_blob_id(&downloaded)].local,
        SyncLocalState::Applied {
            authored_here: false,
            received_remotely: true,
        }
    ));
    assert_eq!(
        rows[&format_blob_id(&pending_upload)]
            .replicas
            .missing_targets,
        1
    );
    assert_eq!(
        rows[&format_blob_id(&uploading)].replicas.uploading_targets,
        1
    );
    assert_eq!(
        rows[&format_blob_id(&uploaded)].replicas.confirmed_targets,
        1
    );
    assert!(matches!(
        rows[&format_blob_id(&skipped)].local,
        SyncLocalState::Skipped
    ));
    assert!(summary
        .rows
        .windows(2)
        .all(|rows| rows[0].created_at_ms >= rows[1].created_at_ms));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn summary_includes_more_than_one_hundred_changes() {
    const ROW_COUNT: usize = 101;

    let key = [31_u8; 32];
    let records = (0..ROW_COUNT)
        .map(|index| {
            let actor = u8::try_from(index).expect("test actor should fit in one byte");
            let timestamp = i64::try_from(index).expect("test timestamp should fit in i64");
            stored_change(
                timestamp,
                timestamp,
                true,
                change_bytes(actor, &format!("change {index}")),
            )
        })
        .collect::<Vec<_>>();
    let inventory = inventory(&records, &key).expect("build large local inventory");
    let server = healthy_server(test_server(1), BTreeMap::new(), 100);

    let summary = configured_summary(
        &inventory,
        &[server],
        &BTreeSet::new(),
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize every local change");

    assert_eq!(summary.rows.len(), ROW_COUNT);
    assert_eq!(summary.rows[0].created_at_ms, 100);
    assert_eq!(summary.rows[ROW_COUNT - 1].created_at_ms, 0);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn an_unavailable_target_makes_replica_confirmation_unknown() {
    let key = [25_u8; 32];
    let bytes = change_bytes(1, "replicate everywhere");
    let inventory = inventory(&[stored_change(0, 10, true, bytes.clone())], &key)
        .expect("build local inventory");
    let blob_id = encrypted_id(&key, &bytes);
    let encrypted_size =
        u64::try_from(inventory.blobs[&blob_id].encrypted.len()).expect("test encrypted size");
    let listed = BTreeMap::from([(blob_id, listed_blob(blob_id, 11, encrypted_size))]);
    let confirmed = healthy_server(test_server(1), listed.clone(), 100);
    let missing = healthy_server(test_server(2), BTreeMap::new(), 100);
    let now = Instant::now();
    let mut unavailable = healthy_server(test_server(3), listed, 90);
    unavailable
        .record_unavailable(
            SyncServerFailure {
                reason: SyncServerFailureReason::Timeout,
                message: "request timed out".to_owned(),
            },
            now,
            RETRY_RECHECK_INTERVAL,
        )
        .expect("record unavailable target");

    let summary = configured_summary(
        &inventory,
        &[confirmed, missing, unavailable],
        &BTreeSet::from([blob_id]),
        &BTreeMap::new(),
        &BTreeSet::new(),
        now,
    )
    .expect("summarize degraded replication");

    assert_eq!(
        summary.rows[0].replicas,
        SyncReplicaCoverage {
            confirmed_targets: 1,
            configured_targets: 3,
            missing_targets: 1,
            uploading_targets: 0,
            unconfirmed_targets: 1,
        }
    );
    assert_eq!(summary.startup.confirmed_targets, 1);
    assert_eq!(summary.startup.missing_targets, 1);
    assert_eq!(summary.startup.unconfirmed_targets, 1);
    assert!(matches!(
        summary.rows[0].servers[2].state,
        SyncReplicaState::Unavailable
    ));
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn a_downloaded_blob_remains_applied_while_another_replica_uploads() {
    let key = [26_u8; 32];
    let bytes = change_bytes(1, "downloaded then fanned out");
    let inventory = inventory(&[stored_change(0, 10, false, bytes.clone())], &key)
        .expect("build downloaded inventory");
    let blob_id = encrypted_id(&key, &bytes);
    let encrypted_size =
        u64::try_from(inventory.blobs[&blob_id].encrypted.len()).expect("test encrypted size");
    let source = test_server(1);
    let replica = test_server(2);
    let servers = [
        healthy_server(
            source,
            BTreeMap::from([(blob_id, listed_blob(blob_id, 11, encrypted_size))]),
            100,
        ),
        healthy_server(replica, BTreeMap::new(), 100),
    ];

    let summary = configured_summary(
        &inventory,
        &servers,
        &BTreeSet::new(),
        &BTreeMap::new(),
        &BTreeSet::from([(replica, blob_id)]),
        Instant::now(),
    )
    .expect("summarize downloaded blob fanout");

    assert!(matches!(
        summary.rows[0].local,
        SyncLocalState::Applied {
            authored_here: false,
            received_remotely: true,
        }
    ));
    assert_eq!(summary.rows[0].replicas.confirmed_targets, 1);
    assert_eq!(summary.rows[0].replicas.uploading_targets, 1);
}

#[wasm_bindgen_test::wasm_bindgen_test]
fn legacy_baseline_records_do_not_grant_startup_replication() {
    let key = [27_u8; 32];
    let bytes = change_bytes(1, "legacy baseline");
    let records = [
        stored_change(0, 10, true, bytes),
        StoredRecord {
            id: 20,
            record: Record::Baseline,
        },
    ];
    let inventory = inventory(&records, &key).expect("build legacy inventory");
    let cutoff = inventory.blobs.keys().copied().collect();
    let servers = [healthy_server(test_server(1), BTreeMap::new(), 100)];

    let summary = configured_summary(
        &inventory,
        &servers,
        &cutoff,
        &BTreeMap::new(),
        &BTreeSet::new(),
        Instant::now(),
    )
    .expect("summarize legacy baseline");

    assert_eq!(summary.startup.confirmed_targets, 0);
    assert_eq!(summary.startup.missing_targets, 1);
    assert_eq!(summary.servers[0].startup, SyncStartupTargetState::Missing);
}
