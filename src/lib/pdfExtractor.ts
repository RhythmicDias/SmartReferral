import * as pdfjsLib from "pdfjs-dist";
// @ts-ignore
import pdfWorker from "pdfjs-dist/build/pdf.worker.mjs?url";
import { readFile } from "@tauri-apps/plugin-fs";
import { FormData } from "../App";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_SCAN_PAGES = 25;

export async function extractInfoFromReport(filePath: string): Promise<Partial<FormData>> {
  const fileBytes = await readFile(filePath);
  if (fileBytes.byteLength > MAX_PDF_BYTES) {
    throw new Error("EMR PDF exceeds the 50 MB safety limit.");
  }

  const loadingTask = pdfjsLib.getDocument({ data: fileBytes });
  const pdf = await loadingTask.promise;

  try {
    let fullText = "";
    const pagesToRead = Math.min(pdf.numPages, MAX_SCAN_PAGES);

    for (let i = 1; i <= pagesToRead; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map((item: any) => item.str).join(" ");
      fullText += pageText + "\n";
    }

    fullText = fullText.replace(/[^\x20-\x7E\n]/g, "");

    // Bounded single-line linear patterns (prevents O(N^2) ReDoS backtracking on large reports)
    const patterns: Record<string, RegExp> = {
      name: /(?:Patient Name|FULL NAME|\bName)[: \t]+([A-Za-z][A-Za-z \t.'-]{0,90}?)(?=[ \t]+(?:Nationality|DOB|Date of Birth|MRN|Patient ID)\b|\n|$)/i,
      dob: /(?:DOB|Date of Birth)[: \t]+(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/i,
      mrn: /(?:MRN|Patient ID|File[ \t]?#)[: \t]+(\d{1,24})/i,
      age: /\bAge[: \t]+(\d{1,3})\b/i,
      gender: /(?:Gender|Sex)[: \t]+(Male|Female|M|F)\b/i,
      doctor: /(?:Consultant|Referring Physician|Consulted Dr)[: \t]+(Dr\.?[ \t][A-Za-z0-9 ,.'-]{1,90}?)(?=[ \t]+Visit Date|\n|$)/i,
      nationality: /Nationality[: \t]+([A-Za-z][A-Za-z \t-]{0,50}?)(?=[ \t]*(?:MRN|DOB)\b|\n|$)/i,
      visit_date: /Visit Date & Time[: \t]+(\d{1,2}\/\d{1,2}\/\d{4}[ \t]+\d{2}:\d{2})/i,
      insurance: /Insurance Company[: \t]+([^\n]{1,120}?)(?=[ \t]+Network Name:|\n|$)/i,
      contact_email: /Email Id[: \t]+([a-zA-Z0-9_.+-]{1,64}@[a-zA-Z0-9-]{1,63}\.[a-zA-Z0-9-.]{2,63})/i,
    };

    const extractedData: Record<string, string> = {};
    for (const [key, pattern] of Object.entries(patterns)) {
      const match = fullText.match(pattern);
      if (match && match[1]) {
        extractedData[key] = match[1].trim();
      }
    }

    const mappedData: Partial<FormData> = {};
    if (extractedData.name) mappedData.patient_name = extractedData.name;
    if (extractedData.dob) mappedData.dob = extractedData.dob;
    if (extractedData.mrn) mappedData.patient_id = extractedData.mrn;
    if (extractedData.doctor) mappedData.clinician = extractedData.doctor;

    const ageSex = `${extractedData.age || ""} / ${extractedData.gender || ""}`.replace(
      /^\s*\/\s*|\s*\/\s*$/g,
      ""
    );
    if (ageSex) mappedData.age_sex = ageSex;

    if (extractedData.nationality) mappedData.nationality = extractedData.nationality;
    if (extractedData.age) mappedData.age = extractedData.age;
    if (extractedData.gender) mappedData.gender = extractedData.gender;
    if (extractedData.visit_date) mappedData.visit_date = extractedData.visit_date;
    if (extractedData.insurance) mappedData.insurance = extractedData.insurance;
    if (extractedData.contact_email) mappedData.contact_email = extractedData.contact_email;

    return mappedData;
  } catch (error: any) {
    throw new Error(error?.message || "Failed to extract text from PDF report.");
  } finally {
    await loadingTask.destroy();
  }
}
