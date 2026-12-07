use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::state::AppState;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBinding {
    pub code: String,
    pub key: String,
    pub alt_key: bool,
    pub ctrl_key: bool,
    pub meta_key: bool,
    pub shift_key: bool,
    pub enabled: bool,
    pub label: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutToggles {
    pub enabled: bool,
    pub global_enabled: bool,
}

fn parse_code(code: &str) -> Option<Code> {
    let c = match code {
        "KeyA" => Code::KeyA,
        "KeyB" => Code::KeyB,
        "KeyC" => Code::KeyC,
        "KeyD" => Code::KeyD,
        "KeyE" => Code::KeyE,
        "KeyF" => Code::KeyF,
        "KeyG" => Code::KeyG,
        "KeyH" => Code::KeyH,
        "KeyI" => Code::KeyI,
        "KeyJ" => Code::KeyJ,
        "KeyK" => Code::KeyK,
        "KeyL" => Code::KeyL,
        "KeyM" => Code::KeyM,
        "KeyN" => Code::KeyN,
        "KeyO" => Code::KeyO,
        "KeyP" => Code::KeyP,
        "KeyQ" => Code::KeyQ,
        "KeyR" => Code::KeyR,
        "KeyS" => Code::KeyS,
        "KeyT" => Code::KeyT,
        "KeyU" => Code::KeyU,
        "KeyV" => Code::KeyV,
        "KeyW" => Code::KeyW,
        "KeyX" => Code::KeyX,
        "KeyY" => Code::KeyY,
        "KeyZ" => Code::KeyZ,
        "Digit0" => Code::Digit0,
        "Digit1" => Code::Digit1,
        "Digit2" => Code::Digit2,
        "Digit3" => Code::Digit3,
        "Digit4" => Code::Digit4,
        "Digit5" => Code::Digit5,
        "Digit6" => Code::Digit6,
        "Digit7" => Code::Digit7,
        "Digit8" => Code::Digit8,
        "Digit9" => Code::Digit9,
        "Numpad0" => Code::Numpad0,
        "Numpad1" => Code::Numpad1,
        "Numpad2" => Code::Numpad2,
        "Numpad3" => Code::Numpad3,
        "Numpad4" => Code::Numpad4,
        "Numpad5" => Code::Numpad5,
        "Numpad6" => Code::Numpad6,
        "Numpad7" => Code::Numpad7,
        "Numpad8" => Code::Numpad8,
        "Numpad9" => Code::Numpad9,
        "F1" => Code::F1,
        "F2" => Code::F2,
        "F3" => Code::F3,
        "F4" => Code::F4,
        "F5" => Code::F5,
        "F6" => Code::F6,
        "F7" => Code::F7,
        "F8" => Code::F8,
        "F9" => Code::F9,
        "F10" => Code::F10,
        "F11" => Code::F11,
        "F12" => Code::F12,
        "F13" => Code::F13,
        "F14" => Code::F14,
        "F15" => Code::F15,
        "F16" => Code::F16,
        "F17" => Code::F17,
        "F18" => Code::F18,
        "F19" => Code::F19,
        "F20" => Code::F20,
        "F21" => Code::F21,
        "F22" => Code::F22,
        "F23" => Code::F23,
        "F24" => Code::F24,
        "Space" => Code::Space,
        "Escape" => Code::Escape,
        "Tab" => Code::Tab,
        "Enter" => Code::Enter,
        "Backspace" => Code::Backspace,
        "Delete" => Code::Delete,
        "ArrowUp" => Code::ArrowUp,
        "ArrowDown" => Code::ArrowDown,
        "ArrowLeft" => Code::ArrowLeft,
        "ArrowRight" => Code::ArrowRight,
        "Backquote" => Code::Backquote,
        "Minus" => Code::Minus,
        "Equal" => Code::Equal,
        "BracketLeft" => Code::BracketLeft,
        "BracketRight" => Code::BracketRight,
        "Backslash" => Code::Backslash,
        "Semicolon" => Code::Semicolon,
        "Quote" => Code::Quote,
        "Comma" => Code::Comma,
        "Period" => Code::Period,
        "Slash" => Code::Slash,
        "Home" => Code::Home,
        "End" => Code::End,
        "PageUp" => Code::PageUp,
        "PageDown" => Code::PageDown,
        _ => return None,
    };
    Some(c)
}

fn key_label_from_code(code: &str) -> &str {
    if let Some(rest) = code.strip_prefix("Key") {
        if rest.len() == 1 {
            return rest;
        }
    }
    if let Some(rest) = code.strip_prefix("Digit") {
        if rest.len() == 1 {
            return rest;
        }
    }
    if let Some(rest) = code.strip_prefix("Numpad") {
        if rest.len() == 1 {
            return rest;
        }
    }
    match code {
        "Backquote" => "`",
        "Minus" => "-",
        "Equal" => "=",
        "BracketLeft" => "[",
        "BracketRight" => "]",
        "Backslash" => "\\",
        "Semicolon" => ";",
        "Quote" => "'",
        "Comma" => ",",
        "Period" => ".",
        "Slash" => "/",
        _ => code,
    }
}

fn binding_to_shortcut(binding: &ShortcutBinding) -> Option<(Shortcut, String)> {
    if !binding.enabled || binding.code.is_empty() {
        return None;
    }
    // Require at least one modifier so bare keys are never hijacked system-wide.
    if !binding.ctrl_key && !binding.alt_key && !binding.shift_key && !binding.meta_key {
        return None;
    }
    let code = parse_code(&binding.code)?;
    let mut mods = Modifiers::empty();
    let mut parts = Vec::new();
    if binding.ctrl_key {
        mods |= Modifiers::CONTROL;
        parts.push("Ctrl");
    }
    if binding.meta_key {
        mods |= Modifiers::SUPER;
        parts.push("Meta");
    }
    if binding.alt_key {
        mods |= Modifiers::ALT;
        parts.push("Alt");
    }
    if binding.shift_key {
        mods |= Modifiers::SHIFT;
        parts.push("Shift");
    }
    let mods_opt = if mods.is_empty() { None } else { Some(mods) };
    parts.push(key_label_from_code(&binding.code));
    Some((Shortcut::new(mods_opt, code), parts.join("+")))
}

pub fn unregister_all(app: &AppHandle) {
    let _ = app.global_shortcut().unregister_all();
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut map) = state.registered_shortcuts.lock() {
            map.clear();
        }
    }
}

pub fn apply_shortcuts(app: &AppHandle, config: &Value, toggles: &ShortcutToggles) -> Value {
    unregister_all(app);

    let mut registered = Vec::new();
    let mut failed = Vec::new();

    if !toggles.enabled || !toggles.global_enabled {
        return json!({
            "config": config,
            "registered": registered,
            "failed": failed,
        });
    }

    let Some(map) = config.as_object() else {
        return json!({
            "config": config,
            "registered": registered,
            "failed": failed,
        });
    };

    for (action_id, raw_binding) in map {
        let Ok(binding) = serde_json::from_value::<ShortcutBinding>(raw_binding.clone()) else {
            continue;
        };
        let Some((shortcut, accelerator)) = binding_to_shortcut(&binding) else {
            continue;
        };
        let action_clone = action_id.clone();
        let accel_clone = accelerator.clone();
        let result = app
            .global_shortcut()
            .on_shortcut(shortcut, move |app_handle, _shortcut, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                if let Some(state) = app_handle.try_state::<AppState>() {
                    if let Some(target_label) = state.shortcut_target_window() {
                        let _ = app_handle.emit_to(
                            &target_label,
                            "tx5dr:shortcut-command",
                            json!({
                                "actionId": action_clone,
                                "accelerator": accel_clone,
                                "source": "app",
                            }),
                        );
                    }
                }
            });

        match result {
            Ok(()) => {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut reg) = state.registered_shortcuts.lock() {
                        reg.insert(action_id.clone(), accelerator.clone());
                    }
                }
                registered.push(json!({
                    "actionId": action_id,
                    "accelerator": accelerator,
                }));
            }
            Err(err) => {
                failed.push(json!({
                    "actionId": action_id,
                    "accelerator": accelerator,
                    "reason": err.to_string(),
                }));
            }
        }
    }

    json!({
        "config": config,
        "registered": registered,
        "failed": failed,
    })
}

#[cfg(test)]
mod tests {
    use super::{binding_to_shortcut, ShortcutBinding};

    #[test]
    fn converts_valid_modified_bindings() {
        let b = ShortcutBinding {
            code: "KeyN".into(),
            key: "N".into(),
            alt_key: true,
            ctrl_key: false,
            meta_key: false,
            shift_key: false,
            enabled: true,
            label: "Alt+N".into(),
        };
        let (_, accel) = binding_to_shortcut(&b).expect("expected valid shortcut");
        assert_eq!(accel, "Alt+N");
    }

    #[test]
    fn rejects_unmodified_or_disabled_bindings() {
        let bare = ShortcutBinding {
            code: "KeyN".into(),
            key: "N".into(),
            alt_key: false,
            ctrl_key: false,
            meta_key: false,
            shift_key: false,
            enabled: true,
            label: "N".into(),
        };
        assert!(binding_to_shortcut(&bare).is_none());

        let disabled = ShortcutBinding {
            alt_key: true,
            enabled: false,
            ..bare
        };
        assert!(binding_to_shortcut(&disabled).is_none());
    }
}
