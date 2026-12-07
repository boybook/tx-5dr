//! OS power-save assertion to prevent macOS App Nap or Windows background throttling
//! from degrading station timer/audio scheduling while the desktop shell is running.

pub struct PowerAssertion {
    #[cfg(target_os = "macos")]
    _activity: Option<objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSObjectProtocol>>>,
}

// The retained NSObject token is only held until drop at app exit.
unsafe impl Send for PowerAssertion {}
unsafe impl Sync for PowerAssertion {}

impl PowerAssertion {
    pub fn start() -> Self {
        #[cfg(target_os = "macos")]
        {
            use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
            let process_info = NSProcessInfo::processInfo();
            let reason = NSString::from_str("TX-5DR radio station runtime requires uninterrupted background scheduling");
            // Prevent App Nap without blocking idle display sleep.
            let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep;
            let activity = process_info.beginActivityWithOptions_reason(options, &reason);
            Self {
                _activity: Some(activity),
            }
        }

        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::System::Power::{
                SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
            };
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
            }
            Self {}
        }

        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Self {}
        }
    }
}

impl Drop for PowerAssertion {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        {
            if let Some(activity) = self._activity.take() {
                use objc2_foundation::NSProcessInfo;
                unsafe {
                    NSProcessInfo::processInfo().endActivity(&activity);
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}
