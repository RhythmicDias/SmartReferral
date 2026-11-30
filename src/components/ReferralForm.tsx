import {
  User,
  Calendar,
  Hash,
  Phone,
  Stethoscope,
  Globe,
  Shield,
  AtSign,
} from "lucide-react";
import { FormData, FormType } from "../App";

interface ReferralFormProps {
  formType: FormType;
  formData: FormData;
  setFormData: React.Dispatch<React.SetStateAction<FormData>>;
  extractedFields: Partial<Record<keyof FormData, boolean>>;
}

interface IconInputProps {
  label: string;
  name: keyof FormData;
  value: string;
  extracted?: boolean;
  icon: React.ReactNode;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

function IconInput({ label, name, value, extracted, icon, onChange }: IconInputProps) {
  return (
    <div className={`field-item ${extracted ? "extracted" : ""}`}>
      <label className="micro-label">{label}</label>
      <div className="input-shell">
        <span className="input-icon">{icon}</span>
        <input name={name} value={value} onChange={onChange} />
      </div>
    </div>
  );
}

export function ReferralForm({
  formType,
  formData,
  setFormData,
  extractedFields,
}: ReferralFormProps) {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const isHighlighted = (key: keyof FormData) =>
    Boolean(extractedFields[key] && formData[key].trim().length > 0);

  if (formType === "External") {
    return (
      <>
        <div className="bento-card">
          <div className="demo-grid">
            <IconInput
              label="Patient Name"
              name="patient_name"
              value={formData.patient_name}
              extracted={isHighlighted("patient_name")}
              icon={<User size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Patient ID (MRN)"
              name="patient_id"
              value={formData.patient_id}
              extracted={isHighlighted("patient_id")}
              icon={<Hash size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Date of Birth"
              name="dob"
              value={formData.dob}
              extracted={isHighlighted("dob")}
              icon={<Calendar size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Nationality"
              name="nationality"
              value={formData.nationality}
              extracted={isHighlighted("nationality")}
              icon={<Globe size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Age"
              name="age"
              value={formData.age}
              extracted={isHighlighted("age")}
              icon={<User size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Gender"
              name="gender"
              value={formData.gender}
              extracted={isHighlighted("gender")}
              icon={<User size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Visit Date"
              name="visit_date"
              value={formData.visit_date}
              extracted={isHighlighted("visit_date")}
              icon={<Calendar size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Insurance"
              name="insurance"
              value={formData.insurance}
              extracted={isHighlighted("insurance")}
              icon={<Shield size={13} />}
              onChange={handleChange}
            />
            <IconInput
              label="Contact Email"
              name="contact_email"
              value={formData.contact_email}
              extracted={isHighlighted("contact_email")}
              icon={<AtSign size={13} />}
              onChange={handleChange}
            />
          </div>
        </div>

        <div className="bento-card">
          <div className="clinical-grid">
            <div className={`field-well full-span ${isHighlighted("referral_to") ? "extracted" : ""}`}>
              <label className="micro-label">Referral To</label>
              <textarea
                name="referral_to"
                rows={2}
                value={formData.referral_to}
                onChange={handleChange}
                placeholder="Physician name, clinic & address..."
              />
            </div>
            <div className={`field-well ${isHighlighted("reason") ? "extracted" : ""}`}>
              <label className="micro-label">Reason for Referral</label>
              <textarea
                name="reason"
                rows={2}
                value={formData.reason}
                onChange={handleChange}
              />
            </div>
            <div className={`field-well ${isHighlighted("clinical_info") ? "extracted" : ""}`}>
              <label className="micro-label">Brief Medical History</label>
              <textarea
                name="clinical_info"
                rows={2}
                value={formData.clinical_info}
                onChange={handleChange}
              />
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="bento-card">
        <div className="demo-grid">
          <IconInput
            label="Patient Name"
            name="patient_name"
            value={formData.patient_name}
            extracted={isHighlighted("patient_name")}
            icon={<User size={13} />}
            onChange={handleChange}
          />
          <IconInput
            label="Age / Sex"
            name="age_sex"
            value={formData.age_sex}
            extracted={isHighlighted("age_sex")}
            icon={<User size={13} />}
            onChange={handleChange}
          />
          <IconInput
            label="Date of Birth"
            name="dob"
            value={formData.dob}
            extracted={isHighlighted("dob")}
            icon={<Calendar size={13} />}
            onChange={handleChange}
          />
          <IconInput
            label="Patient ID (MRN)"
            name="patient_id"
            value={formData.patient_id}
            extracted={isHighlighted("patient_id")}
            icon={<Hash size={13} />}
            onChange={handleChange}
          />
          <IconInput
            label="Contact"
            name="contact_no"
            value={formData.contact_no}
            extracted={isHighlighted("contact_no")}
            icon={<Phone size={13} />}
            onChange={handleChange}
          />
          <IconInput
            label="Clinician"
            name="clinician"
            value={formData.clinician}
            extracted={isHighlighted("clinician")}
            icon={<Stethoscope size={13} />}
            onChange={handleChange}
          />
        </div>
      </div>

      <div className="bento-card">
        <div className="clinical-grid">
          <div className={`field-well full-span ${isHighlighted("diagnosis") ? "extracted" : ""}`}>
            <label className="micro-label">Provisional Diagnosis</label>
            <input name="diagnosis" value={formData.diagnosis} onChange={handleChange} />
          </div>
          <div className={`field-well ${isHighlighted("reason") ? "extracted" : ""}`}>
            <label className="micro-label">Reason for Referral</label>
            <textarea
              name="reason"
              rows={2}
              value={formData.reason}
              onChange={handleChange}
            />
          </div>
          <div className={`field-well ${isHighlighted("investigations") ? "extracted" : ""}`}>
            <label className="micro-label">Prior Investigations</label>
            <textarea
              name="investigations"
              rows={2}
              value={formData.investigations}
              onChange={handleChange}
            />
          </div>
          <div className={`field-well full-span ${isHighlighted("clinical_info") ? "extracted" : ""}`}>
            <label className="micro-label">Clinical Summary</label>
            <textarea
              name="clinical_info"
              rows={2}
              value={formData.clinical_info}
              onChange={handleChange}
            />
          </div>
        </div>
      </div>
    </>
  );
}
