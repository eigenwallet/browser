use automerge::{
    transaction::Transactable, ActorId, AutoCommit, Change, ChangeHash, ReadDoc, ScalarValue,
    Value, ROOT,
};

#[wasm_bindgen_test::wasm_bindgen_test]
fn raw_unique_map_puts_retain_both_entries_once_in_both_merge_orders() {
    let mut ancestor = AutoCommit::new().with_actor(actor(9));
    ancestor
        .put(ROOT, "state/base", "base")
        .expect("write base state");
    let heads = ancestor.get_heads();
    let bytes = ancestor.save();

    let left = raw_put(&bytes, &heads, 1, "state/left", "left");
    let right = raw_put(&bytes, &heads, 2, "state/right", "right");

    assert_raw_states(merge(&bytes, &left, &right));
    assert_raw_states(merge(&bytes, &right, &left));
}

fn raw_put(
    ancestor: &[u8],
    heads: &[ChangeHash],
    actor_byte: u8,
    key: &str,
    value: &str,
) -> Vec<Change> {
    let mut branch = AutoCommit::load(ancestor)
        .expect("load ancestor")
        .with_actor(actor(actor_byte));
    branch.put(ROOT, key, value).expect("put unique state");
    branch.get_changes(heads)
}

fn merge(ancestor: &[u8], first: &[Change], second: &[Change]) -> AutoCommit {
    let mut merged = AutoCommit::load(ancestor).expect("load ancestor");
    merged
        .apply_changes(first.iter().cloned().chain(second.iter().cloned()))
        .expect("merge branches");
    merged
}

fn assert_raw_states(document: AutoCommit) {
    assert_eq!(
        document
            .map_range(ROOT, "state/".to_owned().."state0".to_owned())
            .count(),
        3
    );
    for (key, expected) in [
        ("state/base", "base"),
        ("state/left", "left"),
        ("state/right", "right"),
    ] {
        let candidates = document.get_all(ROOT, key).expect("read state entry");
        assert_eq!(candidates.len(), 1);
        let Some((Value::Scalar(value), _)) = candidates.into_iter().next() else {
            panic!("state entry is not a scalar");
        };
        let ScalarValue::Str(value) = value.as_ref() else {
            panic!("state entry is not a string");
        };
        assert_eq!(value.as_str(), expected);
    }
}

fn actor(byte: u8) -> ActorId {
    ActorId::from([byte; 16])
}
