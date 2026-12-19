//! OS-aware system locale detection and language classification for native
//! desktop UI surfaces (application menu, tray menu, native dialogs) and the
//! supervisor environment.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppLanguage {
    Zh,
    Ja,
    En,
}

impl AppLanguage {
    pub fn from_locale(locale: &str) -> Self {
        let normalized = normalize_locale(locale).unwrap_or_default();
        let lower = normalized.to_ascii_lowercase();
        if lower == "zh" || lower.starts_with("zh-") {
            Self::Zh
        } else if lower == "ja" || lower.starts_with("ja-") {
            Self::Ja
        } else {
            Self::En
        }
    }
}

/// Normalizes a POSIX or BCP-47 locale tag (for example `zh_CN.UTF-8` or
/// `zh-Hans-CN`) into a clean BCP-47 tag. Returns `None` for empty strings and
/// POSIX placeholders (`C`, `POSIX`).
pub fn normalize_locale(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_encoding = trimmed
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .trim();
    if without_encoding.is_empty()
        || without_encoding.eq_ignore_ascii_case("c")
        || without_encoding.eq_ignore_ascii_case("posix")
    {
        return None;
    }
    Some(without_encoding.replace('_', "-"))
}

fn parse_env_locale_list(raw: &str) -> Option<String> {
    raw.split(':').find_map(normalize_locale)
}

#[cfg(any(target_os = "windows", test))]
fn parse_windows_multi_sz_locales(buf: &[u16]) -> Option<String> {
    for slice in buf.split(|&unit| unit == 0) {
        if slice.is_empty() {
            break;
        }
        let candidate = String::from_utf16_lossy(slice);
        if let Some(normalized) = normalize_locale(&candidate) {
            return Some(normalized);
        }
    }
    None
}

fn detect_env_locale() -> Option<String> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"] {
        if let Ok(value) = std::env::var(key) {
            if let Some(locale) = parse_env_locale_list(&value) {
                return Some(locale);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn detect_os_locale() -> Option<String> {
    use objc2_foundation::NSLocale;

    let preferred = NSLocale::preferredLanguages();
    for language in preferred.iter() {
        if let Some(normalized) = normalize_locale(&language.to_string()) {
            return Some(normalized);
        }
    }

    let current = NSLocale::currentLocale().localeIdentifier();
    normalize_locale(&current.to_string())
}

#[cfg(target_os = "windows")]
fn detect_os_locale() -> Option<String> {
    use windows_sys::Win32::Globalization::{
        GetUserDefaultLocaleName, GetUserPreferredUILanguages, MUI_LANGUAGE_NAME,
    };

    const LOCALE_NAME_MAX_LENGTH: usize = 85;

    let mut num_languages: u32 = 0;
    let mut buf_len: u32 = 0;
    let ok = unsafe {
        GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut num_languages,
            std::ptr::null_mut(),
            &mut buf_len,
        )
    };
    if ok != 0 && buf_len > 1 {
        let mut buf = vec![0u16; buf_len as usize];
        let ok = unsafe {
            GetUserPreferredUILanguages(
                MUI_LANGUAGE_NAME,
                &mut num_languages,
                buf.as_mut_ptr(),
                &mut buf_len,
            )
        };
        if ok != 0 {
            if let Some(locale) = parse_windows_multi_sz_locales(&buf) {
                return Some(locale);
            }
        }
    }

    let mut buf = [0u16; LOCALE_NAME_MAX_LENGTH];
    let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    if len > 1 {
        let candidate = String::from_utf16_lossy(&buf[..(len as usize - 1)]);
        if let Some(normalized) = normalize_locale(&candidate) {
            return Some(normalized);
        }
    }

    None
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn detect_os_locale() -> Option<String> {
    None
}

/// Detects the system UI locale across macOS, Windows, and Linux.
///
/// Honors an explicit `TX5DR_LOCALE` override first, then queries the native OS
/// language preference (since GUI-launched macOS and Windows apps do not inherit
/// `LANG`/`LC_ALL`), then falls back to POSIX locale env vars and finally `en-US`.
pub fn detect_system_locale() -> String {
    if let Ok(explicit) = std::env::var("TX5DR_LOCALE") {
        if let Some(locale) = parse_env_locale_list(&explicit) {
            return locale;
        }
    }

    detect_os_locale()
        .or_else(detect_env_locale)
        .unwrap_or_else(|| "en-US".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_posix_and_bcp47_locales() {
        assert_eq!(normalize_locale("zh_CN.UTF-8").as_deref(), Some("zh-CN"));
        assert_eq!(normalize_locale("ja_JP@euro").as_deref(), Some("ja-JP"));
        assert_eq!(normalize_locale("zh-Hans-CN").as_deref(), Some("zh-Hans-CN"));
        assert_eq!(normalize_locale("C"), None);
        assert_eq!(normalize_locale("POSIX.UTF-8"), None);
        assert_eq!(normalize_locale("   "), None);
    }

    #[test]
    fn parses_colon_separated_language_lists() {
        assert_eq!(
            parse_env_locale_list("C:zh_CN.UTF-8:en_US").as_deref(),
            Some("zh-CN")
        );
        assert_eq!(parse_env_locale_list("C:POSIX"), None);
    }

    #[test]
    fn parses_windows_multi_sz_ui_languages() {
        let mut buf: Vec<u16> = "zh-CN".encode_utf16().collect();
        buf.push(0);
        buf.extend("en-US".encode_utf16());
        buf.push(0);
        buf.push(0);

        assert_eq!(parse_windows_multi_sz_locales(&buf).as_deref(), Some("zh-CN"));
    }

    #[test]
    fn classifies_app_language_case_insensitively() {
        assert_eq!(AppLanguage::from_locale("zh-CN"), AppLanguage::Zh);
        assert_eq!(AppLanguage::from_locale("ZH_TW.UTF-8"), AppLanguage::Zh);
        assert_eq!(AppLanguage::from_locale("zh-Hans-US"), AppLanguage::Zh);
        assert_eq!(AppLanguage::from_locale("ja-JP"), AppLanguage::Ja);
        assert_eq!(AppLanguage::from_locale("JA"), AppLanguage::Ja);
        assert_eq!(AppLanguage::from_locale("en-US"), AppLanguage::En);
        assert_eq!(AppLanguage::from_locale("fr-FR"), AppLanguage::En);
        assert_eq!(AppLanguage::from_locale("C"), AppLanguage::En);
    }

    #[test]
    fn detects_a_non_empty_system_locale() {
        let locale = detect_system_locale();
        assert!(!locale.is_empty());
        assert!(!locale.contains('_'));
    }
}
