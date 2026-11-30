import { open } from "@tauri-apps/plugin-dialog";
import { FileText } from "lucide-react";
import { FormData } from "../App";
import { extractInfoFromReport } from "../lib/pdfExtractor";

interface UploadSectionProps {
  medicalReportPath: string | null;
  setMedicalReportPath: (path: string | null) => void;
  onDataExtracted: (data: Partial<FormData>) => void;
  onNotify: (message: string, isError?: boolean) => void;
}

export function UploadSection({
  medicalReportPath,
  setMedicalReportPath,
  onDataExtracted,
  onNotify,
}: UploadSectionProps) {
  const handleBrowse = async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "PDF Files", extensions: ["pdf"] }],
      });
      if (selected && typeof selected === "string") {
        setMedicalReportPath(selected);
      }
    } catch (err) {
      console.error("Failed to open file dialog", err);
    }
  };

  const handleExtract = async () => {
    if (!medicalReportPath) return;
    try {
      const extracted = await extractInfoFromReport(medicalReportPath);
      onDataExtracted(extracted);
      onNotify("Extracted patient details from EMR report.");
    } catch (err: any) {
      onNotify("Extraction Error: " + (err.message || String(err)), true);
    }
  };

  const fileName = medicalReportPath ? medicalReportPath.split(/[\\/]/).pop() : null;

  return (
    <div className="emr-capsule" title={medicalReportPath || "Upload EMR PDF Report"}>
      <FileText size={13} style={{ color: "#94a3b8", flexShrink: 0 }} />
      <span className={`emr-filename ${fileName ? "" : "empty"}`}>
        {fileName || "No EMR PDF"}
      </span>
      <button type="button" className="capsule-btn" onClick={handleBrowse}>
        Browse
      </button>
      <button
        type="button"
        className="capsule-btn"
        onClick={handleExtract}
        disabled={!medicalReportPath}
      >
        Extract
      </button>
    </div>
  );
}
