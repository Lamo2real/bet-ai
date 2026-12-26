//! bet-ai desktop: one native window that shows the bet-ai web app.
//!
//! What it does, and nothing more:
//! - opens the web app address chosen at build time (see build.rs and ../desktop.config.json);
//! - lets that window go only to the app's own address and the Cognito sign-in address;
//! - opens every other link in the person's normal browser;
//! - remembers the window size and position (window-state plugin);
//! - has native menus (Edit is needed for copy and paste on macOS).
//!
//! It has no server, no bookmaker code and no secrets, and the web page gets no access to the
//! computer: no capability grants it any Tauri command (tauri.conf.json, "capabilities": []).

// No console window next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::menu::{MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

/// The web app origin, for example https://dg11cfk7semno.cloudfront.net (set by build.rs).
const APP_URL: &str = env!("BETAI_APP_URL");
/// Comma separated sign-in origins the window may visit (set by build.rs).
const AUTH_ORIGINS: &str = env!("BETAI_AUTH_ORIGINS");
const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAIN: &str = "main";

/// Origins the window may show: the app and the sign-in pages.
fn allowed_origins() -> Vec<Url> {
    std::iter::once(APP_URL)
        .chain(AUTH_ORIGINS.split(',').filter(|s| !s.is_empty()))
        .map(|s| Url::parse(s).expect("build.rs checked these are https origins"))
        .collect()
}

/// The small bundled page (offline/index.html) that checks the connection and then opens the app.
fn is_bundled_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        // Windows and Android serve bundled files from http(s)://tauri.localhost.
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

/// May the window itself go to `url`?
fn may_navigate(url: &Url, allowed: &[Url]) -> bool {
    if is_bundled_page(url) || url.as_str() == "about:blank" {
        return true;
    }
    url.scheme() == "https" && allowed.iter().any(|a| a.origin() == url.origin())
}

/// Links the person's browser or mail app may open. Anything else (file:, custom schemes) is dropped.
fn may_open_outside(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "mailto" | "tel")
}

fn open_outside<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    if may_open_outside(url) {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn app_path(path: &str) -> Url {
    Url::parse(APP_URL)
        .and_then(|base| base.join(path))
        .expect("APP_URL is a valid origin")
}

/// Exposed to every page as a read-only flag, so the web app can say "You are already using the app"
/// and the bundled page knows where to go. It carries no secret and gives no access to the computer.
fn init_script() -> String {
    format!(
        "Object.defineProperty(window,'__BETAI_DESKTOP__',{{value:Object.freeze({{version:{VERSION:?},appUrl:{APP_URL:?}}}),configurable:false,writable:false}});"
    )
}

fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
    let home = MenuItem::with_id(app, "home", "Go to Home", true, Some("CmdOrCtrl+Shift+H"))?;
    let in_browser = MenuItem::with_id(app, "browser", "Open Edgeline in your browser", true, None::<&str>)?;
    let help = MenuItem::with_id(app, "help", "Edgeline Help", true, None::<&str>)?;

    #[cfg(target_os = "macos")]
    let first = SubmenuBuilder::new(app, "Edgeline")
        .about(None)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    #[cfg(not(target_os = "macos"))]
    let first = SubmenuBuilder::new(app, "File").close_window().quit().build()?;

    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&reload)
        .item(&home)
        .separator()
        .fullscreen()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().close_window().build()?;
    let help_menu = SubmenuBuilder::new(app, "Help").item(&help).item(&in_browser).build()?;

    MenuBuilder::new(app)
        .items(&[&first, &edit, &view, &window, &help_menu])
        .build()
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Some(window) = app.get_webview_window(MAIN) else { return };
    match id {
        "reload" => {
            let _ = window.eval("location.reload()");
        }
        "home" => {
            let _ = window.navigate(app_path("/"));
        }
        "help" => {
            let _ = window.navigate(app_path("/help"));
        }
        "browser" => open_outside(app, &app_path("/")),
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = build_menu(&handle)?;
            handle.set_menu(menu)?;
            handle.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));

            let allowed = allowed_origins();
            let nav_handle = handle.clone();
            let new_window_handle = handle.clone();
            let new_window_allowed = allowed.clone();

            WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
                .title("Edgeline")
                .inner_size(1280.0, 840.0)
                .min_inner_size(380.0, 560.0)
                .initialization_script(init_script())
                // Tauri's own file drop handler stops the page from getting drops on Windows (the background photo
                // box). Nothing here listens to Tauri's drop events, so the page gets the normal ones.
                .disable_drag_drop_handler()
                .on_navigation(move |url| {
                    if may_navigate(url, &allowed) {
                        true
                    } else {
                        open_outside(&nav_handle, url);
                        false
                    }
                })
                .on_new_window(move |url, _features| {
                    // A link with target=_blank. Our own pages open in this window, the rest in the browser.
                    if may_navigate(&url, &new_window_allowed) && !is_bundled_page(&url) {
                        if let Some(window) = new_window_handle.get_webview_window(MAIN) {
                            let _ = window.navigate(url);
                        }
                    } else {
                        open_outside(&new_window_handle, &url);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Edgeline could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allowed() -> Vec<Url> {
        vec![
            Url::parse("https://app.example.test").unwrap(),
            Url::parse("https://sign-in.example.test").unwrap(),
        ]
    }

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn the_app_and_sign_in_origins_stay_in_the_window() {
        assert!(may_navigate(&u("https://app.example.test/picks/1"), &allowed()));
        assert!(may_navigate(&u("https://sign-in.example.test/login?x=1"), &allowed()));
        assert!(may_navigate(&u("tauri://localhost/index.html"), &allowed()));
        assert!(may_navigate(&u("http://tauri.localhost/index.html"), &allowed()));
    }

    #[test]
    fn everything_else_leaves_the_window() {
        for s in [
            "https://evil.example.test/",
            "https://app.example.test.evil.test/",
            "http://app.example.test/",
            "https://app.example.test:8443/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
        ] {
            assert!(!may_navigate(&u(s), &allowed()), "{s} must not load in the window");
        }
    }

    #[test]
    fn only_web_mail_and_phone_links_go_to_other_apps() {
        assert!(may_open_outside(&u("https://www.example.test/")));
        assert!(may_open_outside(&u("mailto:help@example.test")));
        assert!(may_open_outside(&u("tel:+4600000000")));
        assert!(!may_open_outside(&u("file:///Applications/Calculator.app")));
        assert!(!may_open_outside(&u("smb://share/x")));
    }

    #[test]
    fn the_build_time_origins_parse() {
        assert!(allowed_origins().len() >= 2);
        assert_eq!(app_path("/help").path(), "/help");
    }
}
