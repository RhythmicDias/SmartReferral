import { useState, useEffect, useRef } from "react";
import {
  X,
  FileText,
  Mail,
  Info,
  Eye,
  EyeOff,
  Plus,
  Bold,
  Italic,
  Underline,
  List,
  Code,
  RotateCcw,
} from "lucide-react";
import {
  BaseDirectory,
  readTextFile,
  writeTextFile,
  readFile,
  writeFile,
  exists,
  mkdir,
} from "@tauri-apps/plugin-fs";
import { appDataDir, join } from "@tauri-apps/api/path";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl as openBrowser } from "@tauri-apps/plugin-opener";
import { invoke } from "@tauri-apps/api/core";
import { checkAndPromptUpdate } from "../lib/updater";

export type SettingsTab = "pdf" | "gmail" | "about";

export interface AppSettings {
  font_name: string;
  font_size: number;
  font_color: string;
  signature_path: string;
  gmail_user: string;
  gmail_app_password: string;
  has_saved_password: boolean;
  email_subject: string;
  email_body: string;
  preset_to: string[];
  preset_cc: string[];
  preset_bcc: string[];
}

export const DEFAULT_EMAIL_SUBJECT =
  "Referral: {referred_to} - {form_type} - {patient_id} - {patient_name}";

export const DEFAULT_HTML_EMAIL_BODY =
  "<p>Dear Team,</p>" +
  "<p>This child, <strong>{patient_name} - {patient_id}</strong>, has been referred to <strong>{referred_to}</strong> at <strong>{form_type}</strong>. Please find the attached medical report and referral form and forward to the appropriately assigned clinician.</p>" +
  "<p>Kind regards,</p>";

const LEGACY_DEFAULT_SUBJECTS = new Set([
  "Referral: {patient_name}",
  "Referral to {referred_to}: {patient_name}",
  "Referral: {form_type} - {referred_to} - {patient_id} - {patient_name}",
]);

const LEGACY_DEFAULT_BODY =
  "<p>Dear <strong>{referred_to}</strong> Team,</p>" +
  "<p>Please find attached the <strong>{form_type}</strong> referral for <strong>{patient_name}</strong> (MRN: {patient_id}).</p>" +
  "<p>Kind regards,<br><strong>{clinician}</strong></p>";

export const defaultSettings: AppSettings = {
  font_name: "Helvetica",
  font_size: 15,
  font_color: "#000000",
  signature_path: "",
  gmail_user: "",
  gmail_app_password: "",
  has_saved_password: false,
  email_subject: DEFAULT_EMAIL_SUBJECT,
  email_body: DEFAULT_HTML_EMAIL_BODY,
  preset_to: [],
  preset_cc: [],
  preset_bcc: [],
};

const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

const HTML_TAG_RE =
  /<\/?(?:p|br|div|span|strong|b|em|i|u|ul|ol|li|table|tr|td|th|h[1-6]|a|blockquote|hr)\b/i;

const DROP_CONTAINER_ELEMENTS =
  "script,iframe,object,embed,form,input,button,select,textarea,meta,link,style,base,svg,math,template,noscript,video,audio";

const ALLOWED_EMAIL_TAGS = new Set([
  "p",
  "br",
  "div",
  "span",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "ul",
  "ol",
  "li",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "blockquote",
  "hr",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

function sanitizeHref(rawHref: string): string | null {
  // Strip all ASCII control chars and whitespace before scheme inspection
  const cleaned = rawHref.replace(/[\x00-\x20]+/g, "");
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return parsed.toString();
    }
  } catch {
    // Reject relative or malformed schemes
  }
  return null;
}

export function sanitizeEmailHtml(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  doc.querySelectorAll(DROP_CONTAINER_ELEMENTS).forEach((el) => el.remove());

  // Snapshot all elements in body; unwrap non-allowlisted tags and strip non-allowlisted attributes
  const allElements = Array.from(doc.body.querySelectorAll("*"));
  for (const el of allElements) {
    const tag = el.tagName.toLowerCase();
    if (!ALLOWED_EMAIL_TAGS.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }

    for (const attr of Array.from(el.attributes)) {
      if (tag === "a" && attr.name.toLowerCase() === "href") {
        const safeUrl = sanitizeHref(attr.value);
        if (safeUrl) {
          el.setAttribute("href", safeUrl);
        } else {
          el.removeAttribute(attr.name);
        }
      } else {
        el.removeAttribute(attr.name);
      }
    }
  }

  return doc.body.innerHTML;
}

function ensureHtmlBody(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw === LEGACY_DEFAULT_BODY) {
    return DEFAULT_HTML_EMAIL_BODY;
  }
  if (HTML_TAG_RE.test(raw)) {
    return sanitizeEmailHtml(raw);
  }
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

function sanitizeEmailArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const valid = raw
    .filter((item): item is string => typeof item === "string")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length <= 254 && isValidEmail(s));
  return Array.from(new Set(valid));
}

function stripSecretsForDisk(
  settings: AppSettings
): Omit<AppSettings, "gmail_app_password" | "has_saved_password"> {
  const { gmail_app_password: _pw, has_saved_password: _has, ...diskSafe } = settings;
  return diskSafe;
}

export async function loadSavedSettings(): Promise<AppSettings> {
  let hasKeychainPassword = false;
  try {
    hasKeychainPassword = await invoke<boolean>("has_gmail_password");
  } catch {
    // Keychain unavailable outside Tauri runtime
  }

  try {
    const hasSettings = await exists("settings.json", { baseDir: BaseDirectory.AppData });
    if (hasSettings) {
      const data = await readTextFile("settings.json", { baseDir: BaseDirectory.AppData });
      const parsed = JSON.parse(data);

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { ...defaultSettings, has_saved_password: hasKeychainPassword };
      }

      // Migrate any legacy plaintext App Password from settings.json into OS Keychain and scrub disk JSON
      if (typeof parsed.gmail_app_password === "string" && parsed.gmail_app_password.trim()) {
        if (!hasKeychainPassword) {
          try {
            hasKeychainPassword = await invoke<boolean>("save_gmail_password", {
              appPassword: parsed.gmail_app_password.trim(),
              clear: false,
            });
          } catch {
            // Ignore keychain error outside Tauri
          }
        }
        delete parsed.gmail_app_password;
        await writeTextFile("settings.json", JSON.stringify(parsed, null, 2), {
          baseDir: BaseDirectory.AppData,
        });
      }

      const fontName =
        typeof parsed.font_name === "string" && parsed.font_name.trim().length <= 40
          ? parsed.font_name.trim()
          : defaultSettings.font_name;

      const rawSize = Number(parsed.font_size);
      const fontSize = Number.isFinite(rawSize)
        ? Math.min(Math.max(Math.round(rawSize), 8), 28)
        : defaultSettings.font_size;

      const fontColor =
        typeof parsed.font_color === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.font_color)
          ? parsed.font_color
          : defaultSettings.font_color;

      const signaturePath =
        typeof parsed.signature_path === "string" && parsed.signature_path.length <= 512
          ? parsed.signature_path
          : "";

      const gmailUser =
        typeof parsed.gmail_user === "string" && parsed.gmail_user.trim().length <= 254
          ? parsed.gmail_user.trim()
          : "";

      const savedSubject =
        typeof parsed.email_subject === "string" &&
        parsed.email_subject.trim() &&
        parsed.email_subject.length <= 300 &&
        !LEGACY_DEFAULT_SUBJECTS.has(parsed.email_subject.trim())
          ? parsed.email_subject
          : DEFAULT_EMAIL_SUBJECT;

      return {
        font_name: fontName,
        font_size: fontSize,
        font_color: fontColor,
        signature_path: signaturePath,
        gmail_user: gmailUser,
        gmail_app_password: "",
        has_saved_password: hasKeychainPassword,
        email_subject: savedSubject,
        email_body: ensureHtmlBody(parsed.email_body),
        preset_to: sanitizeEmailArray(parsed.preset_to),
        preset_cc: sanitizeEmailArray(parsed.preset_cc),
        preset_bcc: sanitizeEmailArray(parsed.preset_bcc),
      };
    }
  } catch {
    console.warn("Could not load saved settings; using defaults.");
  }

  return { ...defaultSettings, has_saved_password: hasKeychainPassword };
}

interface SettingsModalProps {
  initialSettings: AppSettings;
  initialTab?: SettingsTab;
  onClose: () => void;
  onSaved: (updated: AppSettings) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

type PresetKey = "preset_to" | "preset_cc" | "preset_bcc";

const TEMPLATE_VARIABLES = [
  "{patient_name}",
  "{patient_id}",
  "{referred_to}",
  "{clinician}",
  "{form_type}",
];

export function SettingsModal({
  initialSettings,
  initialTab = "pdf",
  onClose,
  onSaved,
  onNotify,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [clearStoredPassword, setClearStoredPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [rawHtmlMode, setRawHtmlMode] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);

  const [draftEmails, setDraftEmails] = useState<Record<PresetKey, string>>({
    preset_to: "",
    preset_cc: "",
    preset_bcc: "",
  });
  const [emailInputError, setEmailInputError] = useState<string | null>(null);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpFeedback, setSmtpFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === "gmail" && !rawHtmlMode && editorRef.current) {
      const clean = sanitizeEmailHtml(settings.email_body);
      if (editorRef.current.innerHTML !== clean) {
        editorRef.current.innerHTML = clean;
      }
    }
  }, [activeTab, rawHtmlMode]);

  const execEditorCommand = (cmd: string, value?: string) => {
    if (rawHtmlMode || !editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(cmd, false, value);
    setSettings((prev) => ({
      ...prev,
      email_body: sanitizeEmailHtml(editorRef.current?.innerHTML || prev.email_body),
    }));
  };

  const insertVariableIntoBody = (variable: string) => {
    if (rawHtmlMode) {
      setSettings((prev) => ({ ...prev, email_body: `${prev.email_body}${variable}` }));
      return;
    }
    if (editorRef.current) {
      editorRef.current.focus();
      document.execCommand("insertText", false, variable);
      setSettings((prev) => ({
        ...prev,
        email_body: sanitizeEmailHtml(editorRef.current?.innerHTML || prev.email_body),
      }));
    }
  };

  const saveSettings = async () => {
    try {
      const appDataExists = await exists("", { baseDir: BaseDirectory.AppData });
      if (!appDataExists) {
        await mkdir("", { baseDir: BaseDirectory.AppData, recursive: true });
      }

      const typedPassword = settings.gmail_app_password.trim();
      const shouldClear = clearStoredPassword && !typedPassword;

      const hasKeychainNow = await invoke<boolean>("save_gmail_password", {
        appPassword: typedPassword,
        clear: shouldClear,
      });

      const sanitizedSettings: AppSettings = {
        ...settings,
        font_size: Math.min(Math.max(Math.round(settings.font_size || 15), 8), 28),
        gmail_app_password: "",
        has_saved_password: hasKeychainNow,
        email_body: sanitizeEmailHtml(settings.email_body),
      };

      await writeTextFile(
        "settings.json",
        JSON.stringify(stripSecretsForDisk(sanitizedSettings), null, 2),
        { baseDir: BaseDirectory.AppData }
      );

      onSaved(sanitizedSettings);
      onClose();
    } catch (err: any) {
      alert("Failed to save settings: " + (err.message || String(err)));
    }
  };

  const handleBrowseSignature = async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
      });
      if (selected && typeof selected === "string") {
        const appDataExists = await exists("", { baseDir: BaseDirectory.AppData });
        if (!appDataExists) {
          await mkdir("", { baseDir: BaseDirectory.AppData, recursive: true });
        }

        const ext = selected.toLowerCase().endsWith(".png") ? "png" : "jpg";
        const storedFileName = `signature.${ext}`;
        const bytes = await readFile(selected);
        await writeFile(storedFileName, bytes, { baseDir: BaseDirectory.AppData });
        const fullAppDataPath = await join(await appDataDir(), storedFileName);
        setSettings((prev) => ({ ...prev, signature_path: fullAppDataPath }));
      }
    } catch (err: any) {
      onNotify("Could not import signature image: " + (err.message || String(err)), true);
    }
  };

  const addPresetEmail = (key: PresetKey) => {
    const raw = draftEmails[key].trim();
    if (!raw) return;

    const candidates = raw
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    const invalid = candidates.find((c) => !isValidEmail(c));
    if (invalid) {
      setEmailInputError(`Invalid email format: "${invalid}"`);
      return;
    }

    setEmailInputError(null);
    setSettings((prev) => {
      const merged = Array.from(new Set([...prev[key], ...candidates]));
      return { ...prev, [key]: merged };
    });
    setDraftEmails((prev) => ({ ...prev, [key]: "" }));
  };

  const removePresetEmail = (key: PresetKey, email: string) => {
    setSettings((prev) => ({
      ...prev,
      [key]: prev[key].filter((item) => item !== email),
    }));
  };

  const handleTestGmail = async () => {
    setSmtpFeedback(null);
    setTestingSmtp(true);
    try {
      const msg = await invoke<string>("test_gmail_connection", {
        gmailUser: settings.gmail_user,
        gmailAppPassword: settings.gmail_app_password,
      });
      setSmtpFeedback({ ok: true, msg });
    } catch (err: any) {
      setSmtpFeedback({ ok: false, msg: String(err) });
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleManualUpdateCheck = async () => {
    try {
      setCheckingUpdate(true);
      setUpdateMsg(null);
      const msg = await checkAndPromptUpdate({
        silentIfCurrent: false,
        onStatus: (statusText, isErr) => {
          setUpdateMsg(statusText);
          onNotify(statusText, isErr);
        },
      });
      if (msg) setUpdateMsg(msg);
    } catch (err: any) {
      setUpdateMsg("Update check failed: " + (err.message || String(err)));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const renderPresetList = (label: string, key: PresetKey, placeholder: string) => (
    <div className="field-item" key={key}>
      <label className="micro-label">{label}</label>
      <div className="chip-editor">
        <div className="chip-input-row">
          <input
            className="settings-input"
            type="email"
            placeholder={placeholder}
            value={draftEmails[key]}
            onChange={(e) => setDraftEmails((prev) => ({ ...prev, [key]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addPresetEmail(key);
              }
            }}
          />
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => addPresetEmail(key)}
          >
            <Plus size={13} /> Add
          </button>
        </div>
        {settings[key].length > 0 && (
          <div className="chip-list">
            {settings[key].map((email) => (
              <span key={email} className="email-chip">
                {email}
                <button
                  type="button"
                  className="chip-remove"
                  onClick={() => removePresetEmail(key, email)}
                  title="Remove email"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const keychainActive = settings.has_saved_password && !clearStoredPassword;

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div className="modal-content" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Settings</h2>
          <button type="button" className="modal-close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-tabs">
          <button
            type="button"
            className={`modal-tab ${activeTab === "pdf" ? "active" : ""}`}
            onClick={() => setActiveTab("pdf")}
          >
            <FileText size={14} /> Document &amp; PDF
          </button>
          <button
            type="button"
            className={`modal-tab ${activeTab === "gmail" ? "active" : ""}`}
            onClick={() => setActiveTab("gmail")}
          >
            <Mail size={14} /> Gmail Integration
          </button>
          <button
            type="button"
            className={`modal-tab ${activeTab === "about" ? "active" : ""}`}
            onClick={() => setActiveTab("about")}
          >
            <Info size={14} /> Updates &amp; About
          </button>
        </div>

        <div className="modal-body">
          {activeTab === "pdf" && (
            <div className="settings-section">
              <div className="settings-section-title">PDF Typography</div>
              <div className="settings-row-3">
                <div className="field-item">
                  <label className="micro-label">Font Family</label>
                  <select
                    className="settings-select"
                    value={settings.font_name}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, font_name: e.target.value }))
                    }
                  >
                    <optgroup label="Modern Sans-Serif">
                      <option value="Helvetica">Helvetica</option>
                      <option value="Calibri">Calibri</option>
                      <option value="Segoe UI">Segoe UI</option>
                      <option value="Arial">Arial</option>
                      <option value="Verdana">Verdana</option>
                      <option value="Tahoma">Tahoma</option>
                      <option value="Trebuchet MS">Trebuchet MS</option>
                      <option value="Corbel">Corbel</option>
                      <option value="Candara">Candara</option>
                    </optgroup>
                    <optgroup label="Classic & Editorial Serif">
                      <option value="Times-Roman">Times New Roman</option>
                      <option value="Georgia">Georgia</option>
                      <option value="Garamond">Garamond</option>
                      <option value="Palatino Linotype">Palatino Linotype</option>
                    </optgroup>
                  </select>
                </div>

                <div className="field-item">
                  <label className="micro-label">Font Size (pt)</label>
                  <input
                    className="settings-input"
                    type="number"
                    min={8}
                    max={28}
                    value={settings.font_size}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        font_size: parseInt(e.target.value, 10) || 15,
                      }))
                    }
                  />
                </div>

                <div className="field-item">
                  <label className="micro-label">Font Color</label>
                  <input
                    type="color"
                    value={settings.font_color}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, font_color: e.target.value }))
                    }
                    style={{
                      height: "31px",
                      width: "100%",
                      border: "1px solid var(--border-color)",
                      borderRadius: "7px",
                      padding: "2px",
                      background: "#ffffff",
                      cursor: "pointer",
                    }}
                  />
                </div>
              </div>

              <div
                style={{
                  background: "var(--bg-well)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "7px",
                  padding: "7px 10px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                }}
              >
                <span className="micro-label">Preview</span>
                <span
                  style={{
                    fontFamily:
                      settings.font_name === "Times-Roman"
                        ? '"Times New Roman", Times, serif'
                        : `"${settings.font_name}", sans-serif`,
                    fontSize: `${Math.min(Math.max(settings.font_size, 10), 20)}px`,
                    color: settings.font_color,
                    lineHeight: 1.25,
                  }}
                >
                  Pediatric Neurology Referral &mdash; MRN-88412
                </span>
              </div>

              <div className="settings-section-title" style={{ marginTop: "6px" }}>
                Clinician Signature (External Referrals)
              </div>
              <div className="field-item">
                <label className="micro-label">Signature Image (PNG / JPG)</label>
                <div style={{ display: "flex", gap: "6px" }}>
                  <input
                    className="settings-input"
                    type="text"
                    readOnly
                    value={settings.signature_path}
                    placeholder="No signature selected..."
                  />
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    style={{ height: "31px" }}
                    onClick={handleBrowseSignature}
                  >
                    Browse
                  </button>
                  {settings.signature_path && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ height: "31px" }}
                      onClick={() => setSettings((prev) => ({ ...prev, signature_path: "" }))}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === "gmail" && (
            <>
              <div className="settings-section">
                <div className="settings-section-title">
                  Gmail Account (SMTP &middot; OS Keychain)
                </div>
                <div className="settings-row-2">
                  <div className="field-item">
                    <label className="micro-label">Sender Gmail ID</label>
                    <input
                      className="settings-input"
                      type="email"
                      placeholder="doctor@gmail.com"
                      value={settings.gmail_user}
                      onChange={(e) =>
                        setSettings((prev) => ({ ...prev, gmail_user: e.target.value }))
                      }
                    />
                  </div>
                  <div className="field-item">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                      }}
                    >
                      <label className="micro-label">Google App Password</label>
                      {keychainActive && !settings.gmail_app_password && (
                        <button
                          type="button"
                          className="popover-link-btn"
                          onClick={() => setClearStoredPassword(true)}
                          title="Remove stored App Password from OS Keychain"
                        >
                          Clear Keychain
                        </button>
                      )}
                    </div>
                    <div className="password-wrap">
                      <input
                        className="settings-input"
                        type={showPassword ? "text" : "password"}
                        placeholder={
                          keychainActive
                            ? "•••••••••••• (Saved in OS Keychain)"
                            : "Enter 16-char App Password"
                        }
                        value={settings.gmail_app_password}
                        onChange={(e) => {
                          setClearStoredPassword(false);
                          setSettings((prev) => ({
                            ...prev,
                            gmail_app_password: e.target.value,
                          }));
                        }}
                      />
                      <button
                        type="button"
                        className="password-eye"
                        onClick={() => setShowPassword((s) => !s)}
                        title={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                  }}
                >
                  <span className="helper-text">
                    Isolated in native OS Keychain (never exposed to JS or disk). Get a{" "}
                    <button
                      type="button"
                      className="inline-link"
                      onClick={() => openBrowser("https://myaccount.google.com/apppasswords")}
                    >
                      Google App Password
                    </button>
                    .
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={handleTestGmail}
                    disabled={testingSmtp}
                  >
                    {testingSmtp ? "Testing..." : "Test Connection"}
                  </button>
                </div>
                {smtpFeedback && (
                  <div
                    className="helper-text"
                    style={{
                      padding: "6px 8px",
                      borderRadius: "6px",
                      background: smtpFeedback.ok ? "#09090b" : "#f1f5f9",
                      color: smtpFeedback.ok ? "#ffffff" : "#0f172a",
                      border: smtpFeedback.ok ? "none" : "1px solid #64748b",
                    }}
                  >
                    {smtpFeedback.msg}
                  </div>
                )}
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Prefilled Recipient Lists</div>
                {emailInputError && (
                  <div className="helper-text" style={{ color: "#0f172a", fontWeight: 600 }}>
                    {emailInputError}
                  </div>
                )}
                {renderPresetList("To Recipients", "preset_to", "Add To email (e.g. intake@clinic.ae)")}
                {renderPresetList("CC Recipients", "preset_cc", "Add CC email (e.g. nursing@neuropedia.ae)")}
                {renderPresetList("BCC Recipients", "preset_bcc", "Add BCC email (e.g. archive@neuropedia.ae)")}
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Rich HTML Email Templates</div>
                <div className="field-item">
                  <label className="micro-label">Subject Template</label>
                  <input
                    className="settings-input"
                    type="text"
                    value={settings.email_subject}
                    placeholder={DEFAULT_EMAIL_SUBJECT}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, email_subject: e.target.value }))
                    }
                  />
                </div>

                <div className="field-item">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <label className="micro-label">Rich HTML Email Body Template</label>
                    <button
                      type="button"
                      className="popover-link-btn"
                      style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                      onClick={() => {
                        setSettings((prev) => ({
                          ...prev,
                          email_body: DEFAULT_HTML_EMAIL_BODY,
                        }));
                        if (editorRef.current) {
                          editorRef.current.innerHTML = DEFAULT_HTML_EMAIL_BODY;
                        }
                      }}
                      title="Restore standard default email body template"
                    >
                      <RotateCcw size={11} /> Reset Template
                    </button>
                  </div>
                  <div className="rich-editor-shell">
                    <div className="rich-toolbar">
                      <div style={{ display: "flex", alignItems: "center", gap: "3px" }}>
                        <button
                          type="button"
                          className="toolbar-btn"
                          disabled={rawHtmlMode}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            execEditorCommand("bold");
                          }}
                          title="Bold"
                        >
                          <Bold size={13} />
                        </button>
                        <button
                          type="button"
                          className="toolbar-btn"
                          disabled={rawHtmlMode}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            execEditorCommand("italic");
                          }}
                          title="Italic"
                        >
                          <Italic size={13} />
                        </button>
                        <button
                          type="button"
                          className="toolbar-btn"
                          disabled={rawHtmlMode}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            execEditorCommand("underline");
                          }}
                          title="Underline"
                        >
                          <Underline size={13} />
                        </button>
                        <button
                          type="button"
                          className="toolbar-btn"
                          disabled={rawHtmlMode}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            execEditorCommand("insertUnorderedList");
                          }}
                          title="Bullet List"
                        >
                          <List size={13} />
                        </button>
                      </div>

                      <button
                        type="button"
                        className={`toolbar-btn code-toggle ${rawHtmlMode ? "active" : ""}`}
                        onClick={() => setRawHtmlMode((m) => !m)}
                        title="Toggle Raw HTML Source vs Visual Editor"
                      >
                        <Code size={12} /> {rawHtmlMode ? "Visual" : "HTML"}
                      </button>
                    </div>

                    {rawHtmlMode ? (
                      <textarea
                        className="rich-raw-textarea"
                        value={settings.email_body}
                        onChange={(e) =>
                          setSettings((prev) => ({ ...prev, email_body: e.target.value }))
                        }
                        placeholder="<p>Dear Team,</p>..."
                      />
                    ) : (
                      <div
                        ref={editorRef}
                        className="rich-editable"
                        contentEditable
                        suppressContentEditableWarning
                        onInput={(e) => {
                          const html = e.currentTarget.innerHTML;
                          setSettings((prev) => ({ ...prev, email_body: html }));
                        }}
                      />
                    )}

                    <div className="var-bar">
                      <span className="helper-text" style={{ marginRight: "2px" }}>
                        Insert variable:
                      </span>
                      {TEMPLATE_VARIABLES.map((v) => (
                        <button
                          key={v}
                          type="button"
                          className="var-chip-btn"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            insertVariableIntoBody(v);
                          }}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === "about" && (
            <div className="settings-section" style={{ gap: "12px" }}>
              <div className="settings-section-title">Application Info</div>
              <div
                style={{
                  background: "var(--bg-well)",
                  border: "1px solid var(--border-subtle)",
                  borderRadius: "8px",
                  padding: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>SmartReferral v1.1.1</div>
                <div className="helper-text">
                  Offline-first clinical referral generator &amp; EMR PDF merger for Windows &amp;
                  macOS. Automatic SHA-256 verified update check runs on startup.
                </div>
                <div className="helper-text">
                  &copy; {new Date().getFullYear()} Neuropedia &middot; Developed by{" "}
                  <button
                    type="button"
                    className="inline-link"
                    onClick={() => openBrowser("https://github.com/RhythmicDias")}
                  >
                    Stephen Dias
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={handleManualUpdateCheck}
                  disabled={checkingUpdate}
                >
                  {checkingUpdate ? "Checking..." : "Check & Download Update"}
                </button>
                {updateMsg && <span className="helper-text">{updateMsg}</span>}
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-black btn-sm" onClick={saveSettings}>
            Save Settings
          </button>
        </div>
      </div>
    </div>
  );
}
