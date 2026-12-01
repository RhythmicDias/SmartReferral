import { useState, useEffect, useRef } from "react";
import "./index.css";
import { UploadSection } from "./components/UploadSection";
import { ReferralForm } from "./components/ReferralForm";
import { RecipientBar, RecipientField } from "./components/RecipientBar";
import {
  SettingsModal,
  AppSettings,
  SettingsTab,
  defaultSettings,
  DEFAULT_EMAIL_SUBJECT,
  DEFAULT_HTML_EMAIL_BODY,
  loadSavedSettings,
  sanitizeEmailHtml,
} from "./components/SettingsModal";
import { Brain, Settings, Mail, RotateCcw, X } from "lucide-react";
import { generateReferralPdf } from "./lib/pdfGenerator";
import { checkAndPromptUpdate } from "./lib/updater";
import { invoke } from "@tauri-apps/api/core";

export type FormType = "NPD" | "CDC" | "External";

export type FormData = {
  patient_name: string;
  age_sex: string;
  dob: string;
  patient_id: string;
  contact_no: string;
  clinician: string;
  reason: string;
  diagnosis: string;
  clinical_info: string;
  investigations: string;

  // External
  nationality: string;
  age: string;
  gender: string;
  visit_date: string;
  insurance: string;
  contact_email: string;
  referral_to: string;
};

const initialFormData: FormData = {
  patient_name: "",
  age_sex: "",
  dob: "",
  patient_id: "",
  contact_no: "",
  clinician: "",
  reason: "",
  diagnosis: "",
  clinical_info: "",
  investigations: "",
  nationality: "",
  age: "",
  gender: "",
  visit_date: "",
  insurance: "",
  contact_email: "",
  referral_to: "",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function interpolateTemplate(
  template: string,
  formData: FormData,
  formType: FormType,
  referredTo: string,
  asHtml = false
): string {
  const wrap = (val: string) => (asHtml ? escapeHtml(val) : val);
  const resolvedReferredTo = (referredTo.trim() || formData.referral_to.trim()).replace(
    /\s*[\r\n]+\s*/g,
    ", "
  );

  return template
    .replace(/\{patient_name\}/gi, wrap(formData.patient_name || "Patient"))
    .replace(/\{patient_id\}/gi, wrap(formData.patient_id || "N/A"))
    .replace(/\{clinician\}/gi, wrap(formData.clinician || ""))
    .replace(/\{form_type\}/gi, wrap(formType))
    .replace(/\{referred_to\}/gi, wrap(resolvedReferredTo));
}

function App() {
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [settingsModalTab, setSettingsModalTab] = useState<SettingsTab | null>(null);
  const [formType, setFormType] = useState<FormType>("NPD");
  const [medicalReportPath, setMedicalReportPath] = useState<string | null>(null);
  const [formData, setFormData] = useState<FormData>(initialFormData);
  const [extractedFields, setExtractedFields] = useState<
    Partial<Record<keyof FormData, boolean>>
  >({});

  const [selectedRecipients, setSelectedRecipients] = useState<
    Record<RecipientField, string[]>
  >({
    to: [],
    cc: [],
    bcc: [],
  });
  const [referredTo, setReferredTo] = useState("");
  const [attachMerged, setAttachMerged] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [status, setStatus] = useState<{ msg: string; isError: boolean } | null>(null);
  const updateCheckedRef = useRef(false);

  const notify = (msg: string, isError = false) => {
    setStatus({ msg, isError });
  };

  useEffect(() => {
    loadSavedSettings().then((loaded) => {
      setSettings(loaded);
    });

    if (!updateCheckedRef.current) {
      updateCheckedRef.current = true;
      checkAndPromptUpdate({ silentIfCurrent: true, onStatus: notify });
    }
  }, []);

  const handleReportSelected = (path: string | null) => {
    setMedicalReportPath(path);
    setAttachMerged(Boolean(path));
  };

  const handleDataExtracted = (data: Partial<FormData>) => {
    setFormData((prev) => ({ ...prev, ...data }));
    setExtractedFields((prev) => {
      const next = { ...prev };
      for (const [key, val] of Object.entries(data)) {
        if (typeof val === "string" && val.trim().length > 0) {
          next[key as keyof FormData] = true;
        }
      }
      return next;
    });
  };

  const handleSettingsSaved = (updated: AppSettings) => {
    setSettings(updated);
    setSelectedRecipients((prev) => ({
      to: prev.to.filter((e) => updated.preset_to.includes(e)),
      cc: prev.cc.filter((e) => updated.preset_cc.includes(e)),
      bcc: prev.bcc.filter((e) => updated.preset_bcc.includes(e)),
    }));
    notify("Settings saved.");
  };

  const handleToggleEmail = (field: RecipientField, email: string) => {
    setSelectedRecipients((prev) => {
      const existsInList = prev[field].includes(email);
      return {
        ...prev,
        [field]: existsInList
          ? prev[field].filter((item) => item !== email)
          : [...prev[field], email],
      };
    });
  };

  const handleSetAllEmails = (field: RecipientField, emails: string[]) => {
    setSelectedRecipients((prev) => ({ ...prev, [field]: emails }));
  };

  const handleGenerate = async (merge = false) => {
    if (!formData.patient_name.trim()) {
      notify("Patient Name is required before generating a referral.", true);
      return;
    }
    if (merge && !medicalReportPath) {
      notify("Select an EMR PDF report first to merge.", true);
      return;
    }

    try {
      const outPath = await generateReferralPdf(
        formType,
        formData,
        settings,
        medicalReportPath,
        merge
      );
      notify(`Saved PDF: ${outPath}`);
    } catch (err) {
      notify("PDF Generation Error: " + String(err), true);
    }
  };

  const handleSendReferralEmail = async () => {
    if (!formData.patient_name.trim()) {
      notify("Patient Name is required before sending a referral email.", true);
      return;
    }

    if (
      !settings.gmail_user.trim() ||
      (!settings.gmail_app_password.trim() && !settings.has_saved_password)
    ) {
      notify("Configure your Gmail ID and App Password in Settings → Gmail Integration.", true);
      setSettingsModalTab("gmail");
      return;
    }

    const totalRecipients =
      selectedRecipients.to.length +
      selectedRecipients.cc.length +
      selectedRecipients.bcc.length;

    if (totalRecipients === 0) {
      notify("Select at least one recipient using the To, CC, or BCC buttons.", true);
      return;
    }

    const shouldMerge = attachMerged && Boolean(medicalReportPath);

    try {
      setSendingEmail(true);
      setStatus({ msg: "Generating PDF and sending email via Gmail...", isError: false });

      const pdfPath = await generateReferralPdf(
        formType,
        formData,
        settings,
        medicalReportPath,
        shouldMerge
      );

      const subject = interpolateTemplate(
        settings.email_subject || DEFAULT_EMAIL_SUBJECT,
        formData,
        formType,
        referredTo,
        false
      );
      const rawBody = interpolateTemplate(
        settings.email_body || DEFAULT_HTML_EMAIL_BODY,
        formData,
        formType,
        referredTo,
        true
      );
      const body = sanitizeEmailHtml(rawBody);

      const responseMsg = await invoke<string>("send_referral_email", {
        payload: {
          gmail_user: settings.gmail_user,
          gmail_app_password: settings.gmail_app_password,
          to: selectedRecipients.to,
          cc: selectedRecipients.cc,
          bcc: selectedRecipients.bcc,
          subject,
          body,
          attachment_path: pdfPath,
        },
      });

      notify(responseMsg);
    } catch (err) {
      notify(String(err), true);
    } finally {
      setSendingEmail(false);
    }
  };

  const clearFields = () => {
    setFormData(initialFormData);
    setExtractedFields({});
    setReferredTo("");
    setMedicalReportPath(null);
    setAttachMerged(false);
    setFormType("NPD");
    setStatus(null);
  };

  return (
    <div className="app-shell">
      <header className="command-bar">
        <div className="brand">
          <Brain size={18} />
          <span>SmartReferral</span>
        </div>

        <div className="segmented-control" role="tablist" aria-label="Referral Form Type">
          {(["NPD", "CDC", "External"] as FormType[]).map((type) => (
            <button
              key={type}
              type="button"
              role="tab"
              aria-selected={formType === type}
              className={`segment-btn ${formType === type ? "active" : ""}`}
              onClick={() => setFormType(type)}
            >
              {type}
            </button>
          ))}
        </div>

        <div className="header-right">
          <UploadSection
            medicalReportPath={medicalReportPath}
            setMedicalReportPath={handleReportSelected}
            onDataExtracted={handleDataExtracted}
            onNotify={notify}
          />
          <button
            type="button"
            className="icon-btn-dark"
            onClick={() => setSettingsModalTab("pdf")}
            title="Settings"
          >
            <Settings size={15} />
          </button>
        </div>
      </header>

      <main className="workspace-body">
        <ReferralForm
          formType={formType}
          formData={formData}
          setFormData={setFormData}
          extractedFields={extractedFields}
        />

        <RecipientBar
          presets={{
            to: settings.preset_to,
            cc: settings.preset_cc,
            bcc: settings.preset_bcc,
          }}
          selected={selectedRecipients}
          onToggleEmail={handleToggleEmail}
          onSetAll={handleSetAllEmails}
          referredTo={referredTo}
          setReferredTo={setReferredTo}
          attachMerged={attachMerged}
          setAttachMerged={setAttachMerged}
          hasMedicalReport={Boolean(medicalReportPath)}
          onOpenGmailSettings={() => setSettingsModalTab("gmail")}
        />
      </main>

      {status && (
        <div className={`status-banner ${status.isError ? "error" : ""}`}>
          <span>{status.msg}</span>
          <button
            type="button"
            className="status-close"
            onClick={() => setStatus(null)}
            title="Dismiss"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <footer className="action-dock">
        <button
          type="button"
          className="btn btn-outline"
          onClick={() => handleGenerate(false)}
          disabled={sendingEmail}
        >
          Generate PDF
        </button>
        <button
          type="button"
          className="btn btn-slate"
          onClick={() => handleGenerate(true)}
          disabled={sendingEmail}
        >
          Merge with EMR
        </button>
        <button
          type="button"
          className="btn btn-black"
          onClick={handleSendReferralEmail}
          disabled={sendingEmail}
        >
          <Mail size={14} />
          {sendingEmail ? "Sending..." : "Send Referral Email"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          style={{ marginLeft: "auto" }}
          onClick={clearFields}
          disabled={sendingEmail}
        >
          <RotateCcw size={13} /> Clear
        </button>
      </footer>

      {settingsModalTab && (
        <SettingsModal
          initialSettings={settings}
          initialTab={settingsModalTab}
          onClose={() => setSettingsModalTab(null)}
          onSaved={handleSettingsSaved}
          onNotify={notify}
        />
      )}
    </div>
  );
}

export default App;
