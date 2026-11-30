import { useState, useEffect, useRef } from "react";
import { Mail, ChevronDown, ChevronUp } from "lucide-react";

export type RecipientField = "to" | "cc" | "bcc";

interface RecipientBarProps {
  presets: Record<RecipientField, string[]>;
  selected: Record<RecipientField, string[]>;
  onToggleEmail: (field: RecipientField, email: string) => void;
  onSetAll: (field: RecipientField, emails: string[]) => void;
  referredTo: string;
  setReferredTo: (val: string) => void;
  attachMerged: boolean;
  setAttachMerged: (val: boolean) => void;
  hasMedicalReport: boolean;
  onOpenGmailSettings: () => void;
}

const LABELS: Record<RecipientField, string> = {
  to: "To",
  cc: "CC",
  bcc: "BCC",
};

export function RecipientBar({
  presets,
  selected,
  onToggleEmail,
  onSetAll,
  referredTo,
  setReferredTo,
  attachMerged,
  setAttachMerged,
  hasMedicalReport,
  onOpenGmailSettings,
}: RecipientBarProps) {
  const [openField, setOpenField] = useState<RecipientField | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openField) return;

    const handleOutside = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenField(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenField(null);
    };

    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [openField]);

  return (
    <div className="bento-card recipient-bar" ref={barRef}>
      <div className="recipient-pills">
        <Mail size={15} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <span className="bar-divider" />

        {(["to", "cc", "bcc"] as RecipientField[]).map((field) => {
          const isOpen = openField === field;
          const options = presets[field];
          const chosen = selected[field];
          const allSelected = options.length > 0 && chosen.length === options.length;

          return (
            <div className="pill-trigger-wrap" key={field}>
              <button
                type="button"
                className={`recipient-pill ${isOpen ? "open" : chosen.length > 0 ? "has-items" : ""}`}
                onClick={() => setOpenField((prev) => (prev === field ? null : field))}
              >
                <span>
                  {LABELS[field]} &middot; {chosen.length}
                </span>
                {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </button>

              {isOpen && (
                <div className="recipient-popover">
                  <div className="popover-header">
                    <span className="micro-label">{LABELS[field]} RECIPIENTS</span>
                    {options.length > 1 && (
                      <button
                        type="button"
                        className="popover-link-btn"
                        onClick={() => onSetAll(field, allSelected ? [] : [...options])}
                      >
                        {allSelected ? "Clear all" : "Select all"}
                      </button>
                    )}
                  </div>

                  {options.length === 0 ? (
                    <div className="popover-empty">
                      <span>No prefilled {LABELS[field]} emails saved yet.</span>
                      <button
                        type="button"
                        className="inline-link"
                        style={{ textAlign: "left" }}
                        onClick={() => {
                          setOpenField(null);
                          onOpenGmailSettings();
                        }}
                      >
                        Add emails in Gmail Settings &rarr;
                      </button>
                    </div>
                  ) : (
                    <div className="popover-list">
                      {options.map((email) => {
                        const isSelected = chosen.includes(email);
                        return (
                          <button
                            key={email}
                            type="button"
                            role="checkbox"
                            aria-checked={isSelected}
                            className={`radio-option ${isSelected ? "selected" : ""}`}
                            onClick={() => onToggleEmail(field, email)}
                          >
                            <span className="radio-dot" />
                            <span className="radio-email-text">{email}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="referred-to-inline" title="Available in email subject & body as {referred_to}">
        <span className="referred-to-tag">Referred To</span>
        <input
          type="text"
          value={referredTo}
          onChange={(e) => setReferredTo(e.target.value)}
          placeholder="Specialist / Dept..."
        />
      </div>

      <label
        className={`switch-label ${hasMedicalReport ? "" : "disabled"}`}
        title={
          hasMedicalReport
            ? "Attach merged Referral + EMR PDF to email"
            : "Upload an EMR PDF first to enable merged attachment"
        }
      >
        <span>Attach Merged EMR</span>
        <button
          type="button"
          role="switch"
          aria-checked={attachMerged && hasMedicalReport}
          disabled={!hasMedicalReport}
          className={`toggle-track ${attachMerged && hasMedicalReport ? "checked" : ""}`}
          onClick={() => {
            if (hasMedicalReport) setAttachMerged(!attachMerged);
          }}
        >
          <span className="toggle-thumb" />
        </button>
      </label>
    </div>
  );
}
