use keyring::Entry;
use lettre::{
    message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const KEYRING_SERVICE: &str = "com.neuropedia.smartreferral";
const KEYRING_ACCOUNT: &str = "gmail_app_password";
const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/RhythmicDias/SmartReferral/releases/latest";
const ALLOWED_RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/RhythmicDias/SmartReferral/releases/download/";

#[derive(Deserialize)]
pub struct SendEmailPayload {
    pub gmail_user: String,
    pub gmail_app_password: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
    pub attachment_path: String,
}

#[derive(Serialize)]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_notes: Option<String>,
    pub html_url: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize, Clone)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

fn keyring_entry() -> Result<Entry, String> {
    Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)
        .map_err(|e| format!("Failed to access OS credential store: {}", e))
}

#[tauri::command]
fn save_gmail_password(app_password: String) -> Result<(), String> {
    let entry = keyring_entry()?;
    let clean: String = app_password
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();

    if clean.is_empty() {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Failed to clear stored credential: {}", e)),
        }
    } else {
        entry
            .set_password(&clean)
            .map_err(|e| format!("Failed to store Gmail App Password in OS keychain: {}", e))
    }
}

#[tauri::command]
fn get_gmail_password() -> Result<String, String> {
    let entry = keyring_entry()?;
    match entry.get_password() {
        Ok(pw) => Ok(pw),
        Err(keyring::Error::NoEntry) => Ok(String::new()),
        Err(e) => Err(format!("Failed to read OS keychain: {}", e)),
    }
}

fn resolve_app_password(provided: &str) -> Result<String, String> {
    let clean: String = provided.chars().filter(|c| !c.is_whitespace()).collect();
    if !clean.is_empty() {
        return Ok(clean);
    }
    get_gmail_password()
}

fn looks_like_html(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    const TAGS: [&str; 19] = [
        "<p>", "<p ", "<br", "<div", "<span", "<strong", "<b>", "<b ", "<em", "<i>", "<u>",
        "<ul", "<ol", "<li", "<table", "<h1", "<h2", "<h3", "<a ",
    ];
    TAGS.iter().any(|t| lower.contains(t))
}

fn normalize_html_body(body: &str) -> String {
    let trimmed = body.trim();
    let inner = if looks_like_html(trimmed) {
        trimmed.to_string()
    } else {
        trimmed
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\n', "<br>")
    };

    format!(
        "<!DOCTYPE html><html><body style=\"font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #0f172a;\">{}</body></html>",
        inner
    )
}

fn strip_html_to_plain(html: &str) -> String {
    let with_breaks = html
        .replace("<br>", "\n")
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("</p>", "\n\n")
        .replace("</div>", "\n")
        .replace("</li>", "\n");

    let mut out = String::with_capacity(with_breaks.len());
    let mut in_tag = false;
    for ch in with_breaks.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }

    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

fn build_gmail_mailer(
    gmail_user: &str,
    gmail_app_password: &str,
) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let user = gmail_user.trim();
    let clean_password = resolve_app_password(gmail_app_password)?;

    if user.is_empty() || clean_password.is_empty() {
        return Err("Gmail address and App Password are required.".to_string());
    }

    let creds = Credentials::new(user.to_string(), clean_password);
    AsyncSmtpTransport::<Tokio1Executor>::relay("smtp.gmail.com")
        .map_err(|e| format!("Failed to configure Gmail SMTP relay: {}", e))
        .map(|builder| {
            builder
                .credentials(creds)
                .timeout(Some(Duration::from_secs(20)))
                .build()
        })
}

#[tauri::command]
async fn test_gmail_connection(
    gmail_user: String,
    gmail_app_password: String,
) -> Result<String, String> {
    let mailer = build_gmail_mailer(&gmail_user, &gmail_app_password)?;
    let ok = mailer
        .test_connection()
        .await
        .map_err(|e| format!("Gmail SMTP authentication failed: {}", e))?;

    if ok {
        Ok("Connected to Gmail SMTP successfully.".to_string())
    } else {
        Err("Gmail SMTP server rejected the connection test.".to_string())
    }
}

#[tauri::command]
async fn send_referral_email(payload: SendEmailPayload) -> Result<String, String> {
    let from_mailbox: Mailbox = payload
        .gmail_user
        .trim()
        .parse()
        .map_err(|e| format!("Invalid sender Gmail address: {}", e))?;

    let clean_subject = payload.subject.replace(['\r', '\n'], " ").trim().to_string();
    let mut builder = Message::builder()
        .from(from_mailbox)
        .subject(clean_subject);

    let mut recipient_count = 0usize;

    for addr in &payload.to {
        let trimmed = addr.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid To address '{}': {}", trimmed, e))?;
            builder = builder.to(mb);
            recipient_count += 1;
        }
    }

    for addr in &payload.cc {
        let trimmed = addr.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid CC address '{}': {}", trimmed, e))?;
            builder = builder.cc(mb);
            recipient_count += 1;
        }
    }

    for addr in &payload.bcc {
        let trimmed = addr.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid BCC address '{}': {}", trimmed, e))?;
            builder = builder.bcc(mb);
            recipient_count += 1;
        }
    }

    if recipient_count == 0 {
        return Err("Select at least one recipient in To, CC, or BCC.".to_string());
    }

    let pdf_bytes = std::fs::read(&payload.attachment_path).map_err(|e| {
        format!(
            "Failed to read generated PDF attachment: {}",
            e
        )
    })?;

    let filename = Path::new(&payload.attachment_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Referral.pdf")
        .to_string();

    let pdf_content_type =
        ContentType::parse("application/pdf").map_err(|e| format!("MIME type error: {}", e))?;
    let attachment = Attachment::new(filename.clone()).body(pdf_bytes, pdf_content_type);

    let html_body = normalize_html_body(&payload.body);
    let plain_body = strip_html_to_plain(&payload.body);

    let email = builder
        .multipart(
            MultiPart::mixed()
                .multipart(
                    MultiPart::alternative()
                        .singlepart(
                            SinglePart::builder()
                                .header(ContentType::TEXT_PLAIN)
                                .body(plain_body),
                        )
                        .singlepart(
                            SinglePart::builder()
                                .header(ContentType::TEXT_HTML)
                                .body(html_body),
                        ),
                )
                .singlepart(attachment),
        )
        .map_err(|e| format!("Failed to build email message: {}", e))?;

    let mailer = build_gmail_mailer(&payload.gmail_user, &payload.gmail_app_password)?;
    mailer
        .send(email)
        .await
        .map_err(|e| format!("Failed to send email via Gmail SMTP: {}", e))?;

    Ok(format!("Referral email sent with {}", filename))
}

fn resolve_system_font_path(file_name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
        let candidate = Path::new(&windir).join("Fonts").join(file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
        None
    }

    #[cfg(target_os = "macos")]
    {
        let candidates: &[&str] = match file_name.to_ascii_lowercase().as_str() {
            "calibri.ttf" => &["Calibri.ttf", "Arial.ttf"],
            "segoeui.ttf" => &["Arial.ttf"],
            "arial.ttf" => &["Arial.ttf"],
            "verdana.ttf" => &["Verdana.ttf"],
            "tahoma.ttf" => &["Tahoma.ttf"],
            "trebuc.ttf" => &["Trebuchet MS.ttf"],
            "corbel.ttf" => &["Corbel.ttf", "Arial.ttf"],
            "candara.ttf" => &["Candara.ttf", "Arial.ttf"],
            "georgia.ttf" => &["Georgia.ttf"],
            "gara.ttf" => &["Garamond.ttf", "Times New Roman.ttf"],
            "pala.ttf" => &["Georgia.ttf", "Times New Roman.ttf"],
            _ => &[file_name],
        };

        let mut dirs = vec![
            PathBuf::from("/System/Library/Fonts/Supplemental"),
            PathBuf::from("/Library/Fonts"),
            PathBuf::from("/System/Library/Fonts"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            dirs.push(Path::new(&home).join("Library/Fonts"));
        }

        for cand in candidates {
            for dir in &dirs {
                let p = dir.join(cand);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = file_name;
        None
    }
}

#[tauri::command]
fn load_system_font(file_name: String) -> Result<tauri::ipc::Response, String> {
    if file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || !file_name.to_ascii_lowercase().ends_with(".ttf")
    {
        return Err("Invalid font file name.".to_string());
    }

    let font_path = resolve_system_font_path(&file_name)
        .ok_or_else(|| format!("System font '{}' not found on this OS.", file_name))?;
    let bytes = std::fs::read(&font_path)
        .map_err(|e| format!("Failed to read system font '{}': {}", file_name, e))?;

    Ok(tauri::ipc::Response::new(bytes))
}

fn parse_semver(ver: &str) -> (u32, u32, u32) {
    let cleaned = ver.trim().trim_start_matches(['v', 'V']);
    let base = cleaned.split(['-', '+']).next().unwrap_or(cleaned);
    let mut parts = base.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_newer_version(current: &str, latest: &str) -> bool {
    parse_semver(latest) > parse_semver(current)
}

fn select_platform_asset(assets: &[GithubAsset], os: &str, arch: &str) -> Option<GithubAsset> {
    match os {
        "windows" => {
            let arch_tokens: &[&str] = if arch == "aarch64" {
                &["arm64", "aarch64"]
            } else {
                &["x64", "x86_64", "amd64"]
            };

            assets
                .iter()
                .find(|a| {
                    let lower = a.name.to_ascii_lowercase();
                    (lower.ends_with(".msi") || lower.ends_with("-setup.exe") || lower.ends_with(".exe"))
                        && arch_tokens.iter().any(|t| lower.contains(t))
                })
                .or_else(|| {
                    assets.iter().find(|a| {
                        let lower = a.name.to_ascii_lowercase();
                        lower.ends_with("-setup.exe") || lower.ends_with(".msi") || lower.ends_with(".exe")
                    })
                })
                .cloned()
        }
        "macos" => {
            let arch_tokens: &[&str] = if arch == "aarch64" {
                &["aarch64", "arm64", "universal"]
            } else {
                &["x64", "x86_64", "universal"]
            };

            assets
                .iter()
                .find(|a| {
                    let lower = a.name.to_ascii_lowercase();
                    lower.ends_with(".dmg") && arch_tokens.iter().any(|t| lower.contains(t))
                })
                .or_else(|| {
                    assets
                        .iter()
                        .find(|a| a.name.to_ascii_lowercase().ends_with(".dmg"))
                })
                .cloned()
        }
        _ => None,
    }
}

#[tauri::command]
async fn check_for_update() -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let client = reqwest::Client::builder()
        .user_agent(format!("SmartReferral/{}", current_version))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let resp = client
        .get(GITHUB_LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub Releases: {}", e))?;

    if resp.status().as_u16() == 404 {
        return Ok(UpdateCheckResult {
            available: false,
            current_version: current_version.clone(),
            latest_version: current_version,
            release_notes: None,
            html_url: "https://github.com/RhythmicDias/SmartReferral/releases".to_string(),
            asset_name: None,
            asset_url: None,
        });
    }

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned status {}", resp.status()));
    }

    let release: GithubRelease = resp
        .json()
        .await
        .map_err(|e| format!("Invalid release metadata from GitHub: {}", e))?;

    let available = is_newer_version(&current_version, &release.tag_name);
    let chosen = select_platform_asset(
        &release.assets,
        std::env::consts::OS,
        std::env::consts::ARCH,
    );

    Ok(UpdateCheckResult {
        available,
        current_version,
        latest_version: release.tag_name,
        release_notes: release.body,
        html_url: release.html_url,
        asset_name: chosen.as_ref().map(|a| a.name.clone()),
        asset_url: chosen.map(|a| a.browser_download_url),
    })
}

fn validate_update_download(asset_url: &str, asset_name: &str) -> Result<String, String> {
    if !asset_url.starts_with(ALLOWED_RELEASE_DOWNLOAD_PREFIX) {
        return Err("Blocked untrusted update download URL.".to_string());
    }

    let safe_name = Path::new(asset_name)
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid installer filename.".to_string())?;

    let lower = safe_name.to_ascii_lowercase();
    if !(lower.ends_with(".msi") || lower.ends_with(".exe") || lower.ends_with(".dmg")) {
        return Err("Unsupported installer file type.".to_string());
    }

    Ok(safe_name.to_string())
}

#[tauri::command]
async fn download_and_install_update(
    asset_url: String,
    asset_name: String,
) -> Result<String, String> {
    let safe_name = validate_update_download(&asset_url, &asset_name)?;

    let client = reqwest::Client::builder()
        .user_agent(format!("SmartReferral/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))?;

    let resp = client
        .get(&asset_url)
        .send()
        .await
        .map_err(|e| format!("Failed to download update: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Download failed with HTTP {}", resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Interrupted while downloading installer: {}", e))?;

    let update_dir = std::env::temp_dir().join("SmartReferral_Updates");
    std::fs::create_dir_all(&update_dir)
        .map_err(|e| format!("Failed to create temporary update folder: {}", e))?;

    let dest_path = update_dir.join(&safe_name);
    std::fs::write(&dest_path, &bytes)
        .map_err(|e| format!("Failed to write installer to disk: {}", e))?;

    #[cfg(target_os = "windows")]
    {
        if safe_name.to_ascii_lowercase().ends_with(".msi") {
            Command::new("msiexec")
                .args(["/i", &dest_path.to_string_lossy()])
                .spawn()
                .map_err(|e| format!("Failed to launch MSI installer: {}", e))?;
        } else {
            Command::new(&dest_path)
                .spawn()
                .map_err(|e| format!("Failed to launch EXE installer: {}", e))?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&dest_path)
            .spawn()
            .map_err(|e| format!("Failed to mount DMG installer: {}", e))?;
    }

    Ok(dest_path.to_string_lossy().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            save_gmail_password,
            get_gmail_password,
            test_gmail_connection,
            send_referral_email,
            load_system_font,
            check_for_update,
            download_and_install_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_gmail_credentials() {
        assert!(build_gmail_mailer("", "abcd efgh ijkl mnop").is_err());
    }

    #[test]
    fn accepts_spaced_app_password_and_builds_mailer() {
        assert!(build_gmail_mailer("doctor@gmail.com", "abcd efgh ijkl mnop").is_ok());
    }

    #[test]
    fn validates_and_loads_system_font() {
        assert!(load_system_font("../calibri.ttf".into()).is_err());
        assert!(load_system_font("calibri.exe".into()).is_err());
        #[cfg(target_os = "windows")]
        assert!(load_system_font("calibri.ttf".into()).is_ok());
    }

    #[test]
    fn normalizes_plain_and_html_bodies() {
        let from_plain = normalize_html_body("Line 1\nLine 2 & <tag>");
        assert!(from_plain.contains("Line 1<br>Line 2 &amp; &lt;tag&gt;"));

        let from_html = normalize_html_body("<p>Dear <b>Team</b>,</p>");
        assert!(from_html.contains("<p>Dear <b>Team</b>,</p>"));
        assert_eq!(
            strip_html_to_plain("<p>Dear <b>Team</b>,<br>Thanks</p>"),
            "Dear Team,\nThanks"
        );
    }

    #[test]
    fn compares_semver_and_selects_platform_assets() {
        assert!(is_newer_version("1.0.61", "v1.0.62"));
        assert!(is_newer_version("1.0.61", "2.0.0"));
        assert!(!is_newer_version("1.0.61", "v1.0.61"));
        assert!(!is_newer_version("1.0.61", "v0.9.9"));

        let assets = vec![
            GithubAsset {
                name: "SmartReferral_1.0.62_x64-setup.exe".into(),
                browser_download_url: "https://github.com/RhythmicDias/SmartReferral/releases/download/v1.0.62/SmartReferral_1.0.62_x64-setup.exe".into(),
            },
            GithubAsset {
                name: "SmartReferral_1.0.62_aarch64.dmg".into(),
                browser_download_url: "https://github.com/RhythmicDias/SmartReferral/releases/download/v1.0.62/SmartReferral_1.0.62_aarch64.dmg".into(),
            },
        ];

        assert_eq!(
            select_platform_asset(&assets, "windows", "x86_64").unwrap().name,
            "SmartReferral_1.0.62_x64-setup.exe"
        );
        assert_eq!(
            select_platform_asset(&assets, "macos", "aarch64").unwrap().name,
            "SmartReferral_1.0.62_aarch64.dmg"
        );
    }

    #[test]
    fn blocks_untrusted_update_urls_and_extensions() {
        assert!(validate_update_download(
            "https://evil.example.com/SmartReferral.exe",
            "SmartReferral.exe"
        )
        .is_err());
        assert!(validate_update_download(
            "https://github.com/RhythmicDias/SmartReferral/releases/download/v1.0.62/payload.bat",
            "payload.bat"
        )
        .is_err());
        assert_eq!(
            validate_update_download(
                "https://github.com/RhythmicDias/SmartReferral/releases/download/v1.0.62/SmartReferral_x64.msi",
                "../SmartReferral_x64.msi"
            )
            .unwrap(),
            "SmartReferral_x64.msi"
        );
    }

    #[test]
    fn rejects_send_without_recipients() {
        let err = tauri::async_runtime::block_on(send_referral_email(SendEmailPayload {
            gmail_user: "doctor@gmail.com".into(),
            gmail_app_password: "abcdefghijklmnop".into(),
            to: vec![],
            cc: vec!["   ".into()],
            bcc: vec![],
            subject: "Referral".into(),
            body: "Attached".into(),
            attachment_path: "nonexistent.pdf".into(),
        }))
        .unwrap_err();
        assert!(err.contains("Select at least one recipient"));
    }

    #[test]
    fn rejects_invalid_recipient_address() {
        let err = tauri::async_runtime::block_on(send_referral_email(SendEmailPayload {
            gmail_user: "doctor@gmail.com".into(),
            gmail_app_password: "abcdefghijklmnop".into(),
            to: vec!["not-an-email".into()],
            cc: vec![],
            bcc: vec![],
            subject: "Referral".into(),
            body: "Attached".into(),
            attachment_path: "nonexistent.pdf".into(),
        }))
        .unwrap_err();
        assert!(err.contains("Invalid To address"));
    }
}
