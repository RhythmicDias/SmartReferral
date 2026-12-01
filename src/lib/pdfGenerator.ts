import { PDFDocument, PDFFont, rgb, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFile, writeFile } from "@tauri-apps/plugin-fs";
import { join, downloadDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { FormData, FormType } from "../App";
import { AppSettings, defaultSettings } from "../components/SettingsModal";

const SYSTEM_TTF_FONTS: Record<string, string> = {
  Calibri: "calibri.ttf",
  "Segoe UI": "segoeui.ttf",
  Arial: "arial.ttf",
  Verdana: "verdana.ttf",
  Tahoma: "tahoma.ttf",
  "Trebuchet MS": "trebuc.ttf",
  Corbel: "corbel.ttf",
  Candara: "Candara.ttf",
  Georgia: "georgia.ttf",
  Garamond: "GARA.TTF",
  "Palatino Linotype": "pala.ttf",
};

const SERIF_FALLBACK_FONTS = new Set(["Times-Roman", "Georgia", "Garamond", "Palatino Linotype"]);
const fontBytesCache = new Map<string, Uint8Array>();

async function loadAndEmbedTtf(pdfDoc: PDFDocument, ttfFile: string): Promise<PDFFont> {
  let fontBytes = fontBytesCache.get(ttfFile);
  if (!fontBytes) {
    const buffer = await invoke<ArrayBuffer>("load_system_font", { fileName: ttfFile });
    fontBytes = new Uint8Array(buffer);
    fontBytesCache.set(ttfFile, fontBytes);
  }
  pdfDoc.registerFontkit(fontkit);
  return pdfDoc.embedFont(fontBytes, { subset: true });
}

async function embedSelectedFont(
  pdfDoc: PDFDocument,
  fontName: string,
  requiresUnicode: boolean
): Promise<PDFFont> {
  const ttfFile = SYSTEM_TTF_FONTS[fontName];
  if (ttfFile) {
    try {
      return await loadAndEmbedTtf(pdfDoc, ttfFile);
    } catch {
      // Fallback below
    }
  }

  // Standard PDF fonts (Helvetica / Times-Roman) use WinAnsi and throw on Unicode (≥, μg, Arabic, etc.)
  if (requiresUnicode) {
    const unicodeFallbackTtf = SERIF_FALLBACK_FONTS.has(fontName) ? "georgia.ttf" : "arial.ttf";
    try {
      return await loadAndEmbedTtf(pdfDoc, unicodeFallbackTtf);
    } catch {
      // Proceed to standard font + per-glyph sanitizer if system font unavailable
    }
  }

  switch (fontName) {
    case "Times-Roman":
      return pdfDoc.embedFont(StandardFonts.TimesRoman);
    case "Courier":
      return pdfDoc.embedFont(StandardFonts.Courier);
    default:
      return pdfDoc.embedFont(StandardFonts.Helvetica);
  }
}

function canFontEncode(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

const COMMON_SYMBOL_ASCII_MAP: Record<string, string> = {
  "\u2265": ">=",
  "\u2264": "<=",
  "\u2260": "!=",
  "\u00b1": "+/-",
  "\u2192": "->",
  "\u2190": "<-",
  "\u2013": "-",
  "\u2014": "--",
  "\u2018": "'",
  "\u2019": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u2022": "*",
  "\u03bc": "u",
};

function ensureEncodableText(font: PDFFont, raw: string): string {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (canFontEncode(font, normalized)) {
    return normalized;
  }

  let out = "";
  for (const ch of normalized) {
    if (ch === "\n") {
      out += "\n";
    } else if (canFontEncode(font, ch)) {
      out += ch;
    } else if (COMMON_SYMBOL_ASCII_MAP[ch] && canFontEncode(font, COMMON_SYMBOL_ASCII_MAP[ch])) {
      out += COMMON_SYMBOL_ASCII_MAP[ch];
    } else {
      out += "?";
    }
  }
  return out;
}

// @ts-ignore
import npdTemplateUrl from "../../templates/neuropedia_referral.pdf?url";
// @ts-ignore
import cdcTemplateUrl from "../../templates/cdc_referral.pdf?url";
// @ts-ignore
import extTemplateUrl from "../../templates/external_referral.pdf?url";

const NEUROPEDIA_COORDS: Record<string, [number, number, number]> = {
  patient_name: [140, 685, 300],
  age_sex: [140, 650, 150],
  dob: [425, 650, 150],
  patient_id: [140, 615, 100],
  contact_no: [425, 615, 100],
  clinician: [160, 580, 480],
  reason: [160, 545, 390],
  diagnosis: [220, 478, 338],
  clinical_info: [210, 376, 338],
  investigations: [235, 307, 328],
};

const EXTERNAL_COORDS: Record<string, [number, number, number]> = {
  patient_name: [125, 735, 200],
  nationality: [400, 735, 150],
  mrn: [125, 725, 200],
  dob: [400, 725, 150],
  gender: [125, 715, 200],
  age: [400, 715, 150],
  clinician: [125, 705, 200],
  visit_date: [400, 705, 150],
  insurance: [125, 676, 200],
  email_id: [400, 665, 100],
  referral_to: [125, 630, 300],
  name_of_professional: [193, 519, 350],
  contact_name: [193, 407, 200],
  contact_dob: [193, 350, 200],
  contact_no: [193, 310, 150],
  contact_email: [360, 310, 50],
  reason: [193, 270, 350],
  clinical_info: [193, 197, 350],
};

const EXTERNAL_HEADER_FIELDS = [
  "patient_name",
  "nationality",
  "mrn",
  "dob",
  "gender",
  "age",
  "clinician",
  "visit_date",
  "insurance",
  "email_id",
];

function hexToRgb(hex: string) {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return rgb(0, 0, 0);
  }
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  return rgb(r, g, b);
}

function clampFontSize(size: unknown): number {
  const num = typeof size === "number" ? size : Number(size);
  if (!Number.isFinite(num)) return 15;
  return Math.min(Math.max(Math.round(num), 8), 28);
}

export async function generateReferralPdf(
  formType: FormType,
  formData: FormData,
  settings: AppSettings = defaultSettings,
  originalReportPath: string | null = null,
  merge: boolean = false
): Promise<string> {
  const isExternal = formType === "External";
  const templatePath = isExternal
    ? extTemplateUrl
    : formType === "NPD"
    ? npdTemplateUrl
    : cdcTemplateUrl;

  const response = await fetch(templatePath);
  if (!response.ok) {
    throw new Error(`Failed to load referral template (${response.status}).`);
  }
  const arrayBuffer = await response.arrayBuffer();
  const templateBytes = new Uint8Array(arrayBuffer);

  const pdfDoc = await PDFDocument.load(templateBytes);
  const firstPage = pdfDoc.getPages()[0];

  const formatDob = (dobStr: string | undefined) => {
    if (!dobStr) return "";
    const match = dobStr.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
    if (match) {
      let [_, d, m, y] = match;
      d = d.padStart(2, "0");
      m = m.padStart(2, "0");
      if (y.length === 2) {
        y = parseInt(y, 10) > 30 ? `19${y}` : `20${y}`;
      }
      return `${d}     ${m}     ${y}`;
    }
    return dobStr;
  };

  const formattedDob = formatDob(formData.dob);

  const mappedData: Record<string, string> = isExternal
    ? {
        patient_name: formData.patient_name,
        age: formData.age,
        dob: formattedDob,
        mrn: formData.patient_id,
        contact_no: formData.contact_no,
        clinician: formData.clinician,
        reason: formData.reason,
        clinical_info: formData.clinical_info,
        nationality: formData.nationality,
        gender: formData.gender,
        visit_date: formData.visit_date,
        insurance: formData.insurance,
        contact_email: formData.contact_email,
        contact_name: formData.patient_name,
        contact_dob: formattedDob,
        referral_to: formData.referral_to,
        name_of_professional: formData.clinician,
        email_id: formData.contact_email,
      }
    : {
        patient_name: formData.patient_name,
        age_sex: formData.age_sex,
        dob: formattedDob,
        patient_id: formData.patient_id,
        contact_no: formData.contact_no,
        clinician: formData.clinician,
        reason: formData.reason,
        diagnosis: formData.diagnosis,
        clinical_info: formData.clinical_info,
        investigations: formData.investigations,
      };

  // Detect any codepoints outside Latin-1/WinAnsi so standard fonts automatically upgrade to Unicode TTF
  const requiresUnicode = Object.values(mappedData).some(
    (val) => Boolean(val) && /[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/.test(val)
  );

  const font = await embedSelectedFont(pdfDoc, settings.font_name, requiresUnicode);
  const customColor = hexToRgb(settings.font_color);
  const blackColor = rgb(0, 0, 0);
  const baseFontSize = clampFontSize(settings.font_size);
  const coords = isExternal ? EXTERNAL_COORDS : NEUROPEDIA_COORDS;

  for (const [key, textValue] of Object.entries(mappedData)) {
    if (!textValue || !coords[key]) continue;

    const [x, y, maxWidth] = coords[key];
    const isHeader = isExternal && EXTERNAL_HEADER_FIELDS.includes(key);
    const fontSize = isExternal && isHeader ? 8 : baseFontSize;
    const color = isHeader ? blackColor : customColor;
    const safeText = ensureEncodableText(font, textValue);

    firstPage.drawText(safeText, {
      x,
      y,
      size: fontSize,
      font,
      color,
      maxWidth,
      lineHeight: fontSize * 1.2,
    });
  }

  if (isExternal && settings.signature_path) {
    try {
      const imageBytes = await readFile(settings.signature_path);
      const image = settings.signature_path.toLowerCase().endsWith("png")
        ? await pdfDoc.embedPng(imageBytes)
        : await pdfDoc.embedJpg(imageBytes);
      const imgDims = image.scaleToFit(115, 100);
      firstPage.drawImage(image, {
        x: 365,
        y: 480 - imgDims.height,
        width: imgDims.width,
        height: imgDims.height,
      });
    } catch {
      // Signature missing or unreadable; continue generating PDF cleanly
    }
  }

  if (merge && originalReportPath) {
    try {
      const reportBytes = await readFile(originalReportPath);
      const reportPdf = await PDFDocument.load(reportBytes, { ignoreEncryption: true });
      const reportPages = await pdfDoc.copyPages(reportPdf, reportPdf.getPageIndices());
      for (const page of reportPages) {
        pdfDoc.addPage(page);
      }
    } catch (err: any) {
      throw new Error(
        "Failed to merge EMR report (verify the PDF is not user-password locked): " +
          (err?.message || String(err))
      );
    }
  }

  const pdfBytes = await pdfDoc.save();

  const safeName =
    formData.patient_name
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .slice(0, 80) || "Patient";
  const downloads = await downloadDir();
  const baseName = merge ? `Referral_EMR_${safeName}.pdf` : `Referral_${safeName}.pdf`;
  const outPath = await join(downloads, baseName);

  await writeFile(outPath, pdfBytes);
  return outPath;
}
