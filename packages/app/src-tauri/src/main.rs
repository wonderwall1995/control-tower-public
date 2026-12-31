// REQ-0097: a window over the control-tower screen. The page gets no Tauri commands.
// REQ-0099: the installed app also starts the server it carries; `pnpm app` still opens a server that is already running.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{create_dir_all, File};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder};

const STOPPED: &str = r"document.body.style.whiteSpace = 'pre-line';
document.body.textContent = 'Control Tower 서버가 꺼졌거나 시작하지 못했습니다.\n이미 켜 둔 Control Tower가 있으면 그 창을 쓰거나, 닫은 뒤 다시 실행하세요.\n자세한 내용: %LOCALAPPDATA%\\dev.controltower.desktop\\server.log';";

/// Node cannot start a script from a `\\?\` path, which Tauri may return on Windows.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|p| p.strip_prefix(r"\\?\")) {
        Some(p) => PathBuf::from(p),
        None => path,
    }
}

fn start_server(window: WebviewWindow) -> Result<(), Box<dyn std::error::Error>> {
    let payload = plain(window.path().resource_dir()?).join("payload");
    let home = plain(window.path().app_local_data_dir()?);
    create_dir_all(&home)?;
    let mut command = Command::new(payload.join("node.exe"));
    command
        .arg(payload.join("start.mjs"))
        .arg(home.join("app"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(File::create(home.join("server.log"))?);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    let mut server = command.spawn()?;
    std::thread::spawn(move || {
        // Held open here until this process ends; start.mjs then stops the server.
        let _stdin = server.stdin.take();
        if let Some(output) = server.stdout.take() {
            for line in BufReader::new(output).split(b'\n').map_while(Result::ok) {
                let line = String::from_utf8_lossy(&line);
                if let Some(Ok(url)) = line.strip_prefix("READY ").map(|url| url.trim().parse()) {
                    let _ = window.navigate(url);
                }
            }
        }
        let _ = window.eval(STOPPED);
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let window = WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_new_window(|url, _| {
                    // Control Tower's own pages open in an app window, other sites in the user's browser.
                    if url.host_str() == Some("127.0.0.1") {
                        return NewWindowResponse::Allow;
                    }
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = Command::new("rundll32")
                            .arg("url.dll,FileProtocolHandler")
                            .arg(url.as_str())
                            .spawn();
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            if !tauri::is_dev() {
                start_server(window)?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Control Tower 창을 열지 못했습니다");
}
