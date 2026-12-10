import type {
  BookingSubmissionInput,
  ValidationFieldError,
  VisitReason,
} from '../types/domain.ts';

const VALID_VISIT_REASONS: ReadonlySet<string> = new Set([
  'prevence',
  'akutni',
  'kontrola',
  'jine',
]);

export function normalizeBirthNumber(raw: string): string {
  return raw.replace(/[\s/]/g, '').trim();
}

export function formatBirthNumber(normalized: string): string {
  const digits = normalizeBirthNumber(normalized);
  if (digits.length >= 9) {
    return `${digits.slice(0, 6)}/${digits.slice(6)}`;
  }
  return digits;
}

export function maskBirthNumber(raw: string): string {
  const digits = normalizeBirthNumber(raw);
  if (digits.length < 7) return '******';
  return `${digits.slice(0, 6)}/${'*'.repeat(digits.length - 6)}`;
}

/**
 * Validates Czech birth number format: 6 digits, '/', and 3 or 4 digits (e.g. 850512/1240).
 */
export function validateCzechBirthNumber(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const cleaned = raw.replace(/\s+/g, '').trim();
  if (!cleaned) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'Zadejte rodné číslo.',
    };
  }

  if (!/^\d{6}\/\d{3,4}$/.test(cleaned)) {
    return {
      valid: false,
      normalized: cleaned,
      error: 'Rodné číslo musí mít formát 6 číslic, lomítko a 3 nebo 4 číslice (např. 850512/1240).',
    };
  }

  return { valid: true, normalized: cleaned };
}

export function normalizePhoneE164(raw: string): string {
  const cleaned = raw.replace(/[\s()-]/g, '').trim();
  if (cleaned.startsWith('00')) {
    return `+${cleaned.slice(2)}`;
  }
  return cleaned;
}

export function validatePhoneE164(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizePhoneE164(raw);
  if (!normalized) {
    return {
      valid: false,
      normalized,
      error: 'Zadejte telefonní číslo ve formátu E.164 (např. +420777123456).',
    };
  }
  if (!/^\+[1-9]\d{6,14}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Neplatný formát telefonu. Použijte mezinárodní formát E.164 (např. +420777123456).',
    };
  }
  return { valid: true, normalized };
}

export function validateEmail(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) {
    return {
      valid: false,
      normalized,
      error: 'Zadejte kontaktní e-mailovou adresu.',
    };
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  if (!emailRegex.test(normalized) || normalized.length > 254) {
    return {
      valid: false,
      normalized,
      error: 'Zadejte platnou e-mailovou adresu (např. jana.novakova@email.cz).',
    };
  }
  return { valid: true, normalized };
}

export interface ValidationResult {
  isValid: boolean;
  errors: ValidationFieldError[];
  sanitized?: {
    first_name: string;
    last_name: string;
    birth_number: string;
    email: string;
    phone: string;
    visit_reason: VisitReason;
    patient_note: string;
    requested_slot_id: string;
  };
}

export function validateBookingPayload(
  input: Partial<BookingSubmissionInput>,
): ValidationResult {
  const errors: ValidationFieldError[] = [];

  const firstName = (input.first_name ?? '').trim();
  const lastName = (input.last_name ?? '').trim();
  const rawBirth = input.birth_number ?? '';
  const rawEmail = input.email ?? '';
  const rawPhone = input.phone ?? '';
  const visitReason = (input.visit_reason ?? '').trim();
  const patientNote = (input.patient_note ?? '').trim();
  const slotId = (input.requested_slot_id ?? '').trim();

  if (!slotId) {
    errors.push({
      field: 'requested_slot_id',
      errorMessage: 'Vyberte volný termín z kalendáře ordinace.',
    });
  }

  if (firstName.length < 2) {
    errors.push({
      field: 'first_name',
      errorMessage: 'Zadejte křestní jméno (minimálně 2 znaky).',
    });
  }

  if (lastName.length < 2) {
    errors.push({
      field: 'last_name',
      errorMessage: 'Zadejte příjmení (minimálně 2 znaky).',
    });
  }

  const birthCheck = validateCzechBirthNumber(rawBirth);
  if (!birthCheck.valid) {
    errors.push({
      field: 'birth_number',
      errorMessage: birthCheck.error ?? 'Neplatné rodné číslo.',
    });
  }

  const emailCheck = validateEmail(rawEmail);
  if (!emailCheck.valid) {
    errors.push({
      field: 'email',
      errorMessage: emailCheck.error ?? 'Neplatný e-mail.',
    });
  }

  const phoneCheck = validatePhoneE164(rawPhone);
  if (!phoneCheck.valid) {
    errors.push({
      field: 'phone',
      errorMessage: phoneCheck.error ?? 'Neplatné telefonní číslo.',
    });
  }

  if (!VALID_VISIT_REASONS.has(visitReason)) {
    errors.push({
      field: 'visit_reason',
      errorMessage: 'Vyberte důvod návštěvy ordinace.',
    });
  }

  if (patientNote.length > 600) {
    errors.push({
      field: 'patient_note',
      errorMessage: 'Poznámka může mít maximálně 600 znaků.',
    });
  }

  if (errors.length > 0) {
    return { isValid: false, errors };
  }

  return {
    isValid: true,
    errors: [],
    sanitized: {
      first_name: firstName,
      last_name: lastName,
      birth_number: birthCheck.normalized,
      email: emailCheck.normalized,
      phone: phoneCheck.normalized,
      visit_reason: visitReason as VisitReason,
      patient_note: patientNote,
      requested_slot_id: slotId,
    },
  };
}

export interface TriageEvaluation {
  requiresManualApproval: boolean;
  exceptionReason: string | null;
}

export function evaluateTriage(params: {
  isNewPatient: boolean;
  visitReason: VisitReason;
  patientNote: string;
}): TriageEvaluation {
  const reasons: string[] = [];

  if (params.isNewPatient) {
    reasons.push('Nový pacient – vstupní prohlídka a založení karty');
  }
  if (params.visitReason === 'akutni') {
    reasons.push('Akutní obtíže – vyžaduje posouzení priority sestrou');
  } else if (params.visitReason === 'jine') {
    reasons.push('Jiný důvod návštěvy – nutné upřesnění požadavku');
  }
  if (params.patientNote.trim().length > 0) {
    reasons.push('Vyplněna nestandardní poznámka pacienta');
  }

  if (reasons.length === 0) {
    return { requiresManualApproval: false, exceptionReason: null };
  }

  return {
    requiresManualApproval: true,
    exceptionReason: reasons.join(' · '),
  };
}
