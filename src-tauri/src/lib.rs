use lettre::{
    message::{header::ContentType, Attachment, Mailbox, MultiPart, SinglePart},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde::Deserialize;
use std::path::Path;
use std::time::Duration;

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
    let clean_password: String = gmail_app_password
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();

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

    let mut builder = Message::builder()
        .from(from_mailbox)
        .subject(payload.subject.trim());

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
            "Failed to read generated PDF at '{}': {}",
            payload.attachment_path, e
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

#[tauri::command]
fn load_system_font(file_name: String) -> Result<tauri::ipc::Response, String> {
    if file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
        || !file_name.to_ascii_lowercase().ends_with(".ttf")
    {
        return Err("Invalid font file name.".to_string());
    }

    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
    let font_path = Path::new(&windir).join("Fonts").join(&file_name);
    let bytes = std::fs::read(&font_path)
        .map_err(|e| format!("Failed to read system font '{}': {}", file_name, e))?;

    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            test_gmail_connection,
            send_referral_email,
            load_system_font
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
        assert!(build_gmail_mailer("doctor@gmail.com", "   ").is_err());
    }

    #[test]
    fn validates_and_loads_system_font() {
        assert!(load_system_font("../calibri.ttf".into()).is_err());
        assert!(load_system_font("calibri.exe".into()).is_err());
        assert!(load_system_font("calibri.ttf".into()).is_ok());
    }

    #[test]
    fn accepts_spaced_app_password_and_builds_mailer() {
        assert!(build_gmail_mailer("doctor@gmail.com", "abcd efgh ijkl mnop").is_ok());
    }

    #[test]
    fn normalizes_plain_and_html_bodies() {
        let from_plain = normalize_html_body("Line 1\nLine 2 & <tag>");
        assert!(from_plain.contains("Line 1<br>Line 2 &amp; &lt;tag&gt;"));

        let from_html = normalize_html_body("<p>Dear <b>Team</b>,</p>");
        assert!(from_html.contains("<p>Dear <b>Team</b>,</p>"));
        assert_eq!(strip_html_to_plain("<p>Dear <b>Team</b>,<br>Thanks</p>"), "Dear Team,\nThanks");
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
