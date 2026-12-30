//! Replays the shared day through the vault. The desktop replays the same file
//! through SQLite in `apps/desktop/src-tauri/src/persistence/parity_tests.rs`.

use frilday_web::Vault;
use serde_json::{json, Value};

const DAY: &str = include_str!("../../frilday-contract/tests/fixtures/daily-loop-v1.json");

fn call(vault: &mut Vault, command: &Value, args: &Value) -> Result<Value, String> {
    vault
        .dispatch(command.as_str().unwrap(), &args.to_string())
        .map(|output| serde_json::from_str(&output).unwrap())
}

#[test]
fn the_shared_day_ends_in_the_shared_state() {
    let day: Value = serde_json::from_str(DAY).unwrap();
    let mut vault = Vault::open(None).unwrap();
    for (index, step) in day["steps"].as_array().unwrap().iter().enumerate() {
        let refused = step["refused"] == json!(true);
        let before = refused.then(|| vault.snapshot().unwrap());
        let result = call(&mut vault, &step["command"], &step["args"]);
        if let Some(before) = before {
            assert_eq!(
                vault.snapshot().unwrap(),
                before,
                "partial write at step {index}"
            );
        }
        assert_eq!(result.is_err(), refused, "step {index}: {step} {result:?}");
        if let Some(expected) = step.get("result") {
            assert_eq!(result.as_ref(), Ok(expected), "step {index}: {step}");
        }
        // Closing the app between any two steps changes nothing.
        let snapshot = vault.snapshot().unwrap();
        vault = Vault::open(Some(&snapshot)).unwrap();
    }

    let data = call(&mut vault, &json!("load_app_data"), &json!({})).unwrap();
    for (name, expected) in day["data"].as_object().unwrap() {
        assert_eq!(&data[name], expected, "{name}");
    }
    for rule in day["rules"].as_array().unwrap() {
        let request = json!({ "request": rule["request"] });
        let result = call(&mut vault, &rule["command"], &request).unwrap();
        assert_eq!(result, rule["result"], "{}", rule["command"]);
    }
}
