//! What the tests written by gen/wire.mjs run on.
#![allow(dead_code)]

use klein_wire::bridge::{Args, Payload};
use klein_wire::{FakeBridge, Klein, Subscription, unknown_shapes_read};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

fn payload(sample: &Value) -> Payload {
    let blobs: Vec<Vec<u8>> = serde_json::from_value(sample["blobs"].clone()).unwrap();
    Payload {
        value: sample["json"].clone(),
        blobs: blobs.into_iter().map(Into::into).collect(),
    }
}

/// Reads a sample as `T`, finds nothing in it that `T` doesn't know, and writes the same back.
fn same<T: Serialize + DeserializeOwned>(name: &str, sample: &Value) {
    let given = payload(sample);
    let before = unknown_shapes_read();
    let read: T = given
        .clone()
        .read()
        .unwrap_or_else(|error| panic!("{name}: {error} in {sample}"));
    assert_eq!(
        unknown_shapes_read(),
        before,
        "{name} doesn't know all of {sample}"
    );
    let back = Payload::of(&read);
    assert_eq!(back, given, "{name}");
}

pub fn round_trip<T: Serialize + DeserializeOwned>(name: &str) {
    static TYPES: LazyLock<Value> =
        LazyLock::new(|| serde_json::from_str(include_str!("../fixtures/types.json")).unwrap());
    let samples = TYPES[name].as_array().unwrap();
    assert!(!samples.is_empty());
    for sample in samples {
        same::<T>(name, sample);
    }
}

static CALLS: LazyLock<Vec<Value>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../fixtures/calls.json")).unwrap());

pub struct Case {
    pub method: String,
    given: Args,
}

impl Case {
    pub fn arg<T: DeserializeOwned>(&self, index: usize) -> T {
        self.given
            .read(index)
            .unwrap_or_else(|error| panic!("{}: argument {index}: {error}", self.method))
    }
}

pub fn check_calls(dispatch: fn(&Klein, &Case)) {
    let bridge = FakeBridge::new();
    let klein = Klein::new(bridge.clone());
    let mut checked = 0;
    for sample in CALLS.iter().filter(|sample| sample["does"] != "event") {
        let given = payload(&sample["given"]);
        let args = Args {
            values: given.value.as_array().unwrap().clone(),
            blobs: given.blobs,
        };
        let case = Case {
            method: sample["method"].as_str().unwrap().to_owned(),
            given: args,
        };
        dispatch(&klein, &case);
        let heard = bridge.heard();
        let [only] = heard.as_slice() else {
            panic!("{} sent {} messages", case.method, heard.len())
        };
        let sent = payload(&sample["sent"]);
        assert_eq!(
            only.channel,
            sample["channel"].as_str().unwrap(),
            "{}",
            case.method
        );
        assert_eq!(only.call, sample["does"] == "call", "{}", case.method);
        assert_eq!(json!(only.args.values), sent.value, "{}", case.method);
        assert_eq!(only.args.blobs, sent.blobs, "{}", case.method);
        bridge.forget_heard();
        checked += 1;
    }
    assert!(checked > 400);
}

pub fn check_event<T: Serialize + 'static>(
    method: &str,
    listen: impl FnOnce(&Klein, Arc<dyn Fn(&T) + Send + Sync>) -> Subscription,
) {
    let sample = CALLS
        .iter()
        .find(|sample| sample["method"] == method)
        .unwrap();
    let channel = sample["channel"].as_str().unwrap();
    let bridge = FakeBridge::new();
    let klein = Klein::new(bridge.clone());
    let heard: Arc<Mutex<Vec<Payload>>> = Arc::default();
    let keep = heard.clone();
    let subscription = listen(
        &klein,
        Arc::new(move |event| keep.lock().unwrap().push(Payload::of(event))),
    );
    let given: Vec<Payload> = sample["payloads"]
        .as_array()
        .unwrap()
        .iter()
        .map(payload)
        .collect();
    for event in &given {
        bridge.emit_payload(channel, event.clone());
    }
    assert_eq!(*heard.lock().unwrap(), given, "{method}");
    drop(subscription);
    bridge.emit_payload(channel, given[0].clone());
    assert_eq!(
        heard.lock().unwrap().len(),
        given.len(),
        "{method} still listens"
    );
}

/// Every method the samples call, with how often.
pub fn sampled() -> HashMap<String, usize> {
    let mut out = HashMap::new();
    for sample in CALLS.iter() {
        *out.entry(sample["method"].as_str().unwrap().to_owned())
            .or_default() += 1;
    }
    out
}
