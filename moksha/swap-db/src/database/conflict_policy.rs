use crate::document_keys::{StateOrder, SwapDocumentKey, WriteStamp};
use anyhow::{Context, Result};
use automerge::{AutoCommit, ReadDoc, ScalarValue, Value, ROOT};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum InvalidValue {
    Container,
    WrongScalar,
    InvalidEnvelope,
    FalseMembership,
}

pub(super) enum Observation<T> {
    Missing,
    One(T),
    Concurrent(Vec<T>),
    Invalid(InvalidValue),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum PolicyError {
    Invalid(InvalidValue),
    ConcurrentValues,
    AmbiguousStamp,
}

pub(super) struct Resolution<T> {
    pub(super) value: Option<T>,
    pub(super) used_concurrent_rule: bool,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct StampedValue {
    stamp: WriteStamp,
    value: String,
}

impl StampedValue {
    pub(super) fn new(stamp: WriteStamp, value: String) -> Self {
        Self { stamp, value }
    }

    pub(super) fn encode(&self) -> Result<String> {
        serde_json::to_string(self).context("Could not encode stamped document metadata")
    }

    pub(super) fn stamp(&self) -> &WriteStamp {
        &self.stamp
    }

    pub(super) fn value(&self) -> &str {
        &self.value
    }

    fn order(&self) -> StateOrder {
        self.stamp.order()
    }
}

pub(super) fn observe_stamped(
    document: &AutoCommit,
    key: &SwapDocumentKey,
) -> Result<Observation<StampedValue>> {
    observe(document, key, |value| {
        let Value::Scalar(value) = value else {
            return Err(InvalidValue::Container);
        };
        let ScalarValue::Str(value) = value.as_ref() else {
            return Err(InvalidValue::WrongScalar);
        };
        serde_json::from_str(value).map_err(|_| InvalidValue::InvalidEnvelope)
    })
}

pub(super) fn observe_string(
    document: &AutoCommit,
    key: &SwapDocumentKey,
) -> Result<Observation<String>> {
    observe(document, key, |value| {
        let Value::Scalar(value) = value else {
            return Err(InvalidValue::Container);
        };
        let ScalarValue::Str(value) = value.as_ref() else {
            return Err(InvalidValue::WrongScalar);
        };
        Ok(value.to_string())
    })
}

pub(super) fn observe_membership(
    document: &AutoCommit,
    key: &SwapDocumentKey,
) -> Result<Observation<()>> {
    observe(document, key, |value| {
        let Value::Scalar(value) = value else {
            return Err(InvalidValue::Container);
        };
        if matches!(value.as_ref(), ScalarValue::Boolean(true)) {
            return Ok(());
        }
        if matches!(value.as_ref(), ScalarValue::Boolean(false)) {
            return Err(InvalidValue::FalseMembership);
        }
        Err(InvalidValue::WrongScalar)
    })
}

pub(super) fn resolve_lww(
    observation: Observation<StampedValue>,
) -> std::result::Result<Resolution<String>, PolicyError> {
    let candidates = candidates(observation)?;
    if candidates.is_empty() {
        return Ok(Resolution {
            value: None,
            used_concurrent_rule: false,
        });
    }
    let distinct_values = candidates
        .iter()
        .map(StampedValue::value)
        .collect::<std::collections::BTreeSet<_>>();
    let greatest = candidates
        .iter()
        .map(StampedValue::order)
        .max()
        .expect("a non-empty candidate list has a greatest stamp");
    let winners = candidates
        .iter()
        .filter(|candidate| candidate.order() == greatest)
        .collect::<Vec<_>>();
    if winners
        .iter()
        .map(|candidate| candidate.value())
        .collect::<std::collections::BTreeSet<_>>()
        .len()
        > 1
    {
        return Err(PolicyError::AmbiguousStamp);
    }

    Ok(Resolution {
        value: Some(winners[0].value().to_owned()),
        used_concurrent_rule: distinct_values.len() > 1,
    })
}

pub(super) fn latest_stamp(
    observation: Observation<StampedValue>,
) -> std::result::Result<Option<WriteStamp>, PolicyError> {
    Ok(candidates(observation)?
        .into_iter()
        .max_by_key(StampedValue::order)
        .map(|candidate| candidate.stamp().clone()))
}

pub(super) fn resolve_write_once(
    observation: Observation<StampedValue>,
) -> std::result::Result<Option<String>, PolicyError> {
    let candidates = candidates(observation)?;
    let values = candidates
        .iter()
        .map(StampedValue::value)
        .collect::<std::collections::BTreeSet<_>>();
    if values.len() > 1 {
        return Err(PolicyError::ConcurrentValues);
    }
    let value = values.into_iter().next().map(str::to_owned);
    Ok(value)
}

pub(super) fn resolve_state_entry(
    observation: Observation<String>,
) -> std::result::Result<Option<String>, PolicyError> {
    let candidates = candidates(observation)?;
    if candidates.len() > 1 {
        return Err(PolicyError::ConcurrentValues);
    }
    Ok(candidates.into_iter().next())
}

pub(super) fn resolve_membership(
    observation: Observation<()>,
) -> std::result::Result<bool, PolicyError> {
    Ok(!candidates(observation)?.is_empty())
}

fn observe<T: PartialEq>(
    document: &AutoCommit,
    key: &SwapDocumentKey,
    parse: impl Fn(Value<'_>) -> std::result::Result<T, InvalidValue>,
) -> Result<Observation<T>> {
    let encoded_key = key.encode()?;
    let mut values = Vec::new();
    for (value, _) in document.get_all(ROOT, &encoded_key)? {
        let value = match parse(value) {
            Ok(value) => value,
            Err(error) => return Ok(Observation::Invalid(error)),
        };
        if !values.contains(&value) {
            values.push(value);
        }
    }
    Ok(match values.len() {
        0 => Observation::Missing,
        1 => Observation::One(values.remove(0)),
        _ => Observation::Concurrent(values),
    })
}

fn candidates<T>(observation: Observation<T>) -> std::result::Result<Vec<T>, PolicyError> {
    match observation {
        Observation::Missing => Ok(Vec::new()),
        Observation::One(value) => Ok(vec![value]),
        Observation::Concurrent(values) => Ok(values),
        Observation::Invalid(error) => Err(PolicyError::Invalid(error)),
    }
}
