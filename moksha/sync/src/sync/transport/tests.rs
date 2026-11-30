use super::TransportFailure;
use moksha_protocol::SyncServerFailureReason;

#[wasm_bindgen_test::wasm_bindgen_test]
fn only_transport_timeouts_rate_limits_and_server_errors_are_retried() {
    for reason in [
        SyncServerFailureReason::Timeout,
        SyncServerFailureReason::Network,
        SyncServerFailureReason::Http { status: 408 },
        SyncServerFailureReason::Http { status: 429 },
        SyncServerFailureReason::Http { status: 500 },
        SyncServerFailureReason::Http { status: 599 },
    ] {
        assert!(TransportFailure::new(reason, "transient").is_transient());
    }
    for reason in [
        SyncServerFailureReason::Http { status: 400 },
        SyncServerFailureReason::Http { status: 401 },
        SyncServerFailureReason::Http { status: 404 },
        SyncServerFailureReason::InvalidResponse,
        SyncServerFailureReason::InvalidInventory,
        SyncServerFailureReason::Integrity,
        SyncServerFailureReason::InconsistentSize,
        SyncServerFailureReason::ListedBlobMissing,
    ] {
        assert!(!TransportFailure::new(reason, "permanent").is_transient());
    }
}
