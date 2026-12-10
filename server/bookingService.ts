import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  encryptSensitiveField,
  hashLookupIdentifier,
} from './crypto.ts';
import {
  evaluateTriage,
  maskBirthNumber,
  normalizeBirthNumber,
  validateBookingPayload,
} from '../src/lib/validation.ts';
import type {
  AppointmentSlot,
  BookingRequest,
  BookingSubmissionInput,
  EnrichedBookingRequest,
  MetricsSummary,
  NotificationLog,
  Patient,
  ValidationFieldError,
  VisitReason,
} from '../src/types/domain.ts';
import { VISIT_REASON_LABELS } from '../src/types/domain.ts';

interface PatientRow {
  patient_id: string;
  first_name: string;
  last_name: string;
  birth_number_encrypted: string;
  birth_number_hash: string;
  birth_number_masked: string;
  email: string;
  phone: string;
  is_new_patient: number;
  created_at: string;
}

interface SlotRow {
  slot_id: string;
  start_time: string;
  end_time: string;
  status: 'FREE' | 'LOCKED' | 'BOOKED';
  request_id: string | null;
  reminder_sent: number;
}

interface RequestRow {
  request_id: string;
  patient_id: string;
  requested_slot_id: string;
  visit_reason: VisitReason;
  patient_note: string;
  requires_manual_approval: number;
  exception_reason: string | null;
  status: BookingRequest['status'];
  rejection_reason: string | null;
  submitted_at: string;
  resolved_at: string | null;
  processing_ms: number | null;
}

function mapSlot(row: SlotRow): AppointmentSlot {
  return {
    slot_id: row.slot_id,
    start_time: row.start_time,
    end_time: row.end_time,
    status: row.status,
    request_id: row.request_id,
    reminder_sent: row.reminder_sent === 1,
  };
}

function mapPublicPatient(row: PatientRow): Omit<Patient, 'birth_number'> & { birth_number_masked: string } {
  return {
    patient_id: row.patient_id,
    first_name: row.first_name,
    last_name: row.last_name,
    birth_number_masked: row.birth_number_masked,
    email: row.email,
    phone: row.phone,
    is_new_patient: row.is_new_patient === 1,
    created_at: row.created_at,
  };
}

function mapRequest(row: RequestRow): BookingRequest {
  return {
    request_id: row.request_id,
    patient_id: row.patient_id,
    requested_slot_id: row.requested_slot_id,
    visit_reason: row.visit_reason,
    patient_note: row.patient_note,
    requires_manual_approval: row.requires_manual_approval === 1,
    exception_reason: row.exception_reason,
    status: row.status,
    rejection_reason: row.rejection_reason,
    submitted_at: row.submitted_at,
    resolved_at: row.resolved_at,
    processing_ms: row.processing_ms,
  };
}

function formatCzDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('cs-CZ', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function listSlots(
  db: DatabaseSync,
  options: { status?: 'FREE' | 'LOCKED' | 'BOOKED'; days?: number; now?: Date } = {},
): AppointmentSlot[] {
  const days = options.days ?? 30;
  const now = options.now ?? new Date();
  const maxDate = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  const minDate = now.toISOString();

  if (options.status) {
    const rows = db
      .prepare(
        'SELECT * FROM appointment_slots WHERE status = ? AND start_time >= ? AND start_time <= ? ORDER BY start_time ASC',
      )
      .all(options.status, minDate, maxDate) as unknown as SlotRow[];
    return rows.map(mapSlot);
  }

  const rows = db
    .prepare(
      'SELECT * FROM appointment_slots WHERE start_time >= ? AND start_time <= ? ORDER BY start_time ASC',
    )
    .all(minDate, maxDate) as unknown as SlotRow[];
  return rows.map(mapSlot);
}

export function getAlternativeSlots(
  db: DatabaseSync,
  excludeSlotId: string,
  preferredStartTime?: string,
  limit = 6,
  now: Date = new Date(),
): AppointmentSlot[] {
  const minDate = now.toISOString();
  const rows = db
    .prepare(
      "SELECT * FROM appointment_slots WHERE status = 'FREE' AND slot_id != ? AND start_time >= ? ORDER BY start_time ASC",
    )
    .all(excludeSlotId, minDate) as unknown as SlotRow[];

  if (!preferredStartTime) {
    return rows.slice(0, limit).map(mapSlot);
  }

  const targetMs = new Date(preferredStartTime).getTime();
  return [...rows]
    .sort(
      (a, b) =>
        Math.abs(new Date(a.start_time).getTime() - targetMs) -
        Math.abs(new Date(b.start_time).getTime() - targetMs),
    )
    .slice(0, limit)
    .map(mapSlot);
}

export function searchPatients(
  db: DatabaseSync,
  query: { birth_number?: string; q?: string },
): Array<Omit<Patient, 'birth_number'> & { birth_number_masked: string }> {
  if (query.birth_number && query.birth_number.trim()) {
    const normalized = normalizeBirthNumber(query.birth_number);
    const hash = hashLookupIdentifier(normalized);
    const row = db
      .prepare('SELECT * FROM patients WHERE birth_number_hash = ?')
      .get(hash) as PatientRow | undefined;
    return row ? [mapPublicPatient(row)] : [];
  }

  const text = (query.q ?? '').trim().toLowerCase();
  if (!text) {
    const rows = db
      .prepare('SELECT * FROM patients ORDER BY created_at DESC')
      .all() as unknown as PatientRow[];
    return rows.map(mapPublicPatient);
  }

  const normalizedDigits = normalizeBirthNumber(text);
  const byHash =
    normalizedDigits.length >= 9
      ? (db
          .prepare('SELECT * FROM patients WHERE birth_number_hash = ?')
          .get(hashLookupIdentifier(normalizedDigits)) as PatientRow | undefined)
      : undefined;

  if (byHash) {
    return [mapPublicPatient(byHash)];
  }

  const like = `%${text}%`;
  const rows = db
    .prepare(
      `SELECT * FROM patients
       WHERE LOWER(first_name) LIKE ? OR LOWER(last_name) LIKE ? OR LOWER(email) LIKE ?
       ORDER BY created_at DESC`,
    )
    .all(like, like, like) as unknown as PatientRow[];
  return rows.map(mapPublicPatient);
}

export function createPatientRecord(
  db: DatabaseSync,
  input: {
    first_name: string;
    last_name: string;
    birth_number: string;
    email: string;
    phone: string;
  },
  now: Date = new Date(),
): { found: boolean; patient: PatientRow } {
  const normalized = normalizeBirthNumber(input.birth_number);
  const hash = hashLookupIdentifier(normalized);
  const existing = db
    .prepare('SELECT * FROM patients WHERE birth_number_hash = ?')
    .get(hash) as PatientRow | undefined;

  if (existing) {
    // Update contact details if changed, preserving is_new_patient flag
    db.prepare('UPDATE patients SET first_name = ?, last_name = ?, email = ?, phone = ? WHERE patient_id = ?').run(
      input.first_name,
      input.last_name,
      input.email,
      input.phone,
      existing.patient_id,
    );
    const updated = db
      .prepare('SELECT * FROM patients WHERE patient_id = ?')
      .get(existing.patient_id) as unknown as PatientRow;
    return { found: true, patient: updated };
  }

  const patientId = crypto.randomUUID();
  const createdAt = now.toISOString();
  const masked = maskBirthNumber(input.birth_number);
  const encrypted = encryptSensitiveField(input.birth_number);

  db.prepare(`
    INSERT INTO patients (
      patient_id, first_name, last_name,
      birth_number_encrypted, birth_number_hash, birth_number_masked,
      email, phone, is_new_patient, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    patientId,
    input.first_name,
    input.last_name,
    encrypted,
    hash,
    masked,
    input.email,
    input.phone,
    createdAt,
  );

  const inserted = db
    .prepare('SELECT * FROM patients WHERE patient_id = ?')
    .get(patientId) as unknown as PatientRow;
  return { found: false, patient: inserted };
}

export type BookingSubmissionOutcome =
  | {
      ok: false;
      httpStatus: 422;
      code: 'VALIDATION_ERROR';
      errors: ValidationFieldError[];
    }
  | {
      ok: false;
      httpStatus: 409;
      code: 'SLOT_TAKEN';
      message: string;
      alternatives: AppointmentSlot[];
    }
  | {
      ok: true;
      httpStatus: 201;
      booking: EnrichedBookingRequest;
      notifications: NotificationLog[];
    };

export function submitBooking(
  db: DatabaseSync,
  rawInput: Partial<BookingSubmissionInput>,
  options: {
    now?: Date;
    onNurseAlert?: (booking: EnrichedBookingRequest) => void;
    onSlotChanged?: (slot: AppointmentSlot) => void;
  } = {},
): BookingSubmissionOutcome {
  const startMs = Date.now();
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  // 1. Validate completeness and format (FR-02, FR-03)
  const validation = validateBookingPayload(rawInput);
  if (!validation.isValid || !validation.sanitized) {
    db.prepare(
      'INSERT INTO validation_events (event_id, submitted_at, error_count, fields_json) VALUES (?, ?, ?, ?)',
    ).run(
      crypto.randomUUID(),
      nowIso,
      validation.errors.length,
      JSON.stringify(validation.errors.map((e) => e.field)),
    );
    return {
      ok: false,
      httpStatus: 422,
      code: 'VALIDATION_ERROR',
      errors: validation.errors,
    };
  }

  const data = validation.sanitized;

  // 2. Lookup or create patient (FR-04, FR-05)
  const { patient } = createPatientRecord(
    db,
    {
      first_name: data.first_name,
      last_name: data.last_name,
      birth_number: data.birth_number,
      email: data.email,
      phone: data.phone,
    },
    now,
  );

  // 3. Atomic transactional slot check & booking / triage (FR-06, FR-07, FR-08, NFR-02)
  db.exec('BEGIN IMMEDIATE');
  try {
    const slot = db
      .prepare('SELECT * FROM appointment_slots WHERE slot_id = ?')
      .get(data.requested_slot_id) as SlotRow | undefined;

    if (!slot || slot.status !== 'FREE') {
      db.exec('COMMIT');
      const alternatives = getAlternativeSlots(
        db,
        data.requested_slot_id,
        slot?.start_time,
        6,
        now,
      );
      return {
        ok: false,
        httpStatus: 409,
        code: 'SLOT_TAKEN',
        message:
          'Vybraný termín byl mezitím obsazen jiným pacientem. Vyberte si prosím některý z nejbližších volných termínů níže — vaše zadané údaje zůstaly zachovány.',
        alternatives,
      };
    }

    const triage = evaluateTriage({
      isNewPatient: patient.is_new_patient === 1,
      visitReason: data.visit_reason,
      patientNote: data.patient_note,
    });

    const requestId = crypto.randomUUID();
    const createdNotifications: NotificationLog[] = [];

    if (!triage.requiresManualApproval) {
      // Auto-approved (AC-04): atomically lock & book slot
      const updateResult = db
        .prepare(
          "UPDATE appointment_slots SET status = 'BOOKED', request_id = ? WHERE slot_id = ? AND status = 'FREE'",
        )
        .run(requestId, slot.slot_id);

      if (updateResult.changes !== 1) {
        db.exec('ROLLBACK');
        const alternatives = getAlternativeSlots(db, slot.slot_id, slot.start_time, 6, now);
        return {
          ok: false,
          httpStatus: 409,
          code: 'SLOT_TAKEN',
          message: 'Vybraný termín byl mezitím obsazen jiným pacientem.',
          alternatives,
        };
      }

      const resolvedIso = new Date().toISOString();
      const processingMs = Math.max(1, Date.now() - startMs);

      db.prepare(`
        INSERT INTO booking_requests (
          request_id, patient_id, requested_slot_id, visit_reason, patient_note,
          requires_manual_approval, exception_reason, status, rejection_reason,
          submitted_at, resolved_at, processing_ms
        ) VALUES (?, ?, ?, ?, ?, 0, NULL, 'APPROVED', NULL, ?, ?, ?)
      `).run(
        requestId,
        patient.patient_id,
        slot.slot_id,
        data.visit_reason,
        data.patient_note,
        nowIso,
        resolvedIso,
        processingMs,
      );

      // FR-13: Send confirmation (EMAIL + SMS)
      const visitLabel = VISIT_REASON_LABELS[data.visit_reason];
      const formattedTime = formatCzDateTime(slot.start_time);
      const confirmMsg = `Dobrý den, ${patient.first_name} ${patient.last_name}, vaše rezervace (${visitLabel}) dne ${formattedTime} v Ordinaci MedPoint (Letenské náměstí 14, Praha 7) je potvrzena. Prosíme o příchod 10 minut před termínem s kartičkou pojištěnce.`;

      const emailNotif: NotificationLog = {
        notification_id: crypto.randomUUID(),
        request_id: requestId,
        type: 'CONFIRMATION',
        channel: 'EMAIL',
        recipient: patient.email,
        subject: `Potvrzení rezervace termínu (${formattedTime})`,
        message: confirmMsg,
        scheduled_for: resolvedIso,
        sent_at: resolvedIso,
      };
      const smsNotif: NotificationLog = {
        notification_id: crypto.randomUUID(),
        request_id: requestId,
        type: 'CONFIRMATION',
        channel: 'SMS',
        recipient: patient.phone,
        subject: 'Potvrzení termínu — Ordinace MedPoint',
        message: `Ordinace MedPoint: Termín ${formattedTime} (${visitLabel}) je potvrzen.`,
        scheduled_for: resolvedIso,
        sent_at: resolvedIso,
      };

      // FR-14: Schedule 24h reminder
      const reminderTime = new Date(
        new Date(slot.start_time).getTime() - 24 * 60 * 60 * 1000,
      ).toISOString();
      const reminderNotif: NotificationLog = {
        notification_id: crypto.randomUUID(),
        request_id: requestId,
        type: 'REMINDER_24H',
        channel: 'SMS',
        recipient: patient.phone,
        subject: 'Připomínka blížící se rezervace (24 h předem)',
        message: `Připomínáme zítřejší návštěvu v Ordinaci MedPoint dne ${formattedTime}.`,
        scheduled_for: reminderTime,
        sent_at: null,
      };

      const insertNotif = db.prepare(`
        INSERT INTO notification_logs (
          notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const n of [emailNotif, smsNotif, reminderNotif]) {
        insertNotif.run(
          n.notification_id,
          n.request_id,
          n.type,
          n.channel,
          n.recipient,
          n.subject,
          n.message,
          n.scheduled_for,
          n.sent_at,
        );
        createdNotifications.push(n);
      }

      db.exec('COMMIT');

      const updatedSlot = mapSlot(
        db.prepare('SELECT * FROM appointment_slots WHERE slot_id = ?').get(slot.slot_id) as unknown as SlotRow,
      );
      const reqRow = db
        .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
        .get(requestId) as unknown as RequestRow;
      const enriched: EnrichedBookingRequest = {
        ...mapRequest(reqRow),
        patient: mapPublicPatient(patient),
        slot: updatedSlot,
      };

      options.onSlotChanged?.(updatedSlot);
      return {
        ok: true,
        httpStatus: 201,
        booking: enriched,
        notifications: createdNotifications,
      };
    }

    // Manual nurse approval required (FR-09, AC-05)
    db.prepare(`
      INSERT INTO booking_requests (
        request_id, patient_id, requested_slot_id, visit_reason, patient_note,
        requires_manual_approval, exception_reason, status, rejection_reason,
        submitted_at, resolved_at, processing_ms
      ) VALUES (?, ?, ?, ?, ?, 1, ?, 'PENDING_NURSE', NULL, ?, NULL, NULL)
    `).run(
      requestId,
      patient.patient_id,
      slot.slot_id,
      data.visit_reason,
      data.patient_note,
      triage.exceptionReason,
      nowIso,
    );

    const nurseNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'NURSE_ALERT',
      channel: 'IN_APP',
      recipient: 'sestra@medpoint.cz',
      subject: `Žádost o manuální schválení: ${patient.first_name} ${patient.last_name}`,
      message: `${triage.exceptionReason ?? 'Nestandardní případ'} · Termín ${formatCzDateTime(slot.start_time)}`,
      scheduled_for: nowIso,
      sent_at: nowIso,
    };

    db.prepare(`
      INSERT INTO notification_logs (
        notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      nurseNotif.notification_id,
      nurseNotif.request_id,
      nurseNotif.type,
      nurseNotif.channel,
      nurseNotif.recipient,
      nurseNotif.subject,
      nurseNotif.message,
      nurseNotif.scheduled_for,
      nurseNotif.sent_at,
    );
    createdNotifications.push(nurseNotif);

    db.exec('COMMIT');

    const reqRow = db
      .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
      .get(requestId) as unknown as RequestRow;
    const enriched: EnrichedBookingRequest = {
      ...mapRequest(reqRow),
      patient: mapPublicPatient(patient),
      slot: mapSlot(slot),
    };

    options.onNurseAlert?.(enriched);
    return {
      ok: true,
      httpStatus: 201,
      booking: enriched,
      notifications: createdNotifications,
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore if already rolled back
    }
    throw err;
  }
}

export function listBookingRequests(
  db: DatabaseSync,
  statusFilter?: BookingRequest['status'],
): EnrichedBookingRequest[] {
  const rows = (
    statusFilter
      ? db
          .prepare('SELECT * FROM booking_requests WHERE status = ? ORDER BY submitted_at DESC')
          .all(statusFilter)
      : db.prepare('SELECT * FROM booking_requests ORDER BY submitted_at DESC').all()
  ) as unknown as RequestRow[];

  return rows.map((r) => {
    const patientRow = db
      .prepare('SELECT * FROM patients WHERE patient_id = ?')
      .get(r.patient_id) as unknown as PatientRow;
    const slotRow = db
      .prepare('SELECT * FROM appointment_slots WHERE slot_id = ?')
      .get(r.requested_slot_id) as SlotRow | undefined;
    return {
      ...mapRequest(r),
      patient: mapPublicPatient(patientRow),
      slot: slotRow ? mapSlot(slotRow) : null,
    };
  });
}

export function getBookingRequestById(
  db: DatabaseSync,
  requestId: string,
): EnrichedBookingRequest | null {
  const r = db
    .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
    .get(requestId) as RequestRow | undefined;
  if (!r) return null;
  const patientRow = db
    .prepare('SELECT * FROM patients WHERE patient_id = ?')
    .get(r.patient_id) as unknown as PatientRow;
  const slotRow = db
    .prepare('SELECT * FROM appointment_slots WHERE slot_id = ?')
    .get(r.requested_slot_id) as SlotRow | undefined;
  return {
    ...mapRequest(r),
    patient: mapPublicPatient(patientRow),
    slot: slotRow ? mapSlot(slotRow) : null,
  };
}

export type NurseDecisionOutcome =
  | { ok: false; httpStatus: 404 | 409 | 422; message: string; alternatives?: AppointmentSlot[] }
  | { ok: true; booking: EnrichedBookingRequest; notifications: NotificationLog[] };

export function approveBookingRequest(
  db: DatabaseSync,
  requestId: string,
  options: {
    overrideSlotId?: string;
    now?: Date;
    onUpdate?: (booking: EnrichedBookingRequest) => void;
    onSlotChanged?: (slot: AppointmentSlot) => void;
  } = {},
): NurseDecisionOutcome {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const reqRow = db
      .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
      .get(requestId) as RequestRow | undefined;

    if (!reqRow) {
      db.exec('ROLLBACK');
      return { ok: false, httpStatus: 404, message: 'Žádost nebyla nalezena.' };
    }
    if (reqRow.status !== 'PENDING_NURSE') {
      db.exec('ROLLBACK');
      return { ok: false, httpStatus: 409, message: 'Žádost již byla vyřízena.' };
    }

    const targetSlotId = options.overrideSlotId ?? reqRow.requested_slot_id;
    const slotRow = db
      .prepare('SELECT * FROM appointment_slots WHERE slot_id = ?')
      .get(targetSlotId) as SlotRow | undefined;

    if (!slotRow || slotRow.status !== 'FREE') {
      db.exec('ROLLBACK');
      const alternatives = getAlternativeSlots(db, targetSlotId, slotRow?.start_time, 6, now);
      return {
        ok: false,
        httpStatus: 409,
        message: 'Požadovaný termín byl mezitím obsazen. Vyberte prosím náhradní termín.',
        alternatives,
      };
    }

    const updateSlot = db
      .prepare(
        "UPDATE appointment_slots SET status = 'BOOKED', request_id = ? WHERE slot_id = ? AND status = 'FREE'",
      )
      .run(requestId, targetSlotId);

    if (updateSlot.changes !== 1) {
      db.exec('ROLLBACK');
      return {
        ok: false,
        httpStatus: 409,
        message: 'Požadovaný termín byl mezitím obsazen.',
        alternatives: getAlternativeSlots(db, targetSlotId, slotRow.start_time, 6, now),
      };
    }

    const processingMs = Math.max(
      1,
      now.getTime() - new Date(reqRow.submitted_at).getTime(),
    );

    db.prepare(`
      UPDATE booking_requests
      SET status = 'APPROVED', requested_slot_id = ?, resolved_at = ?, processing_ms = ?
      WHERE request_id = ?
    `).run(targetSlotId, nowIso, processingMs, requestId);

    // Mark patient as registered once their first booking is approved
    db.prepare('UPDATE patients SET is_new_patient = 0 WHERE patient_id = ?').run(reqRow.patient_id);

    const patientRow = db
      .prepare('SELECT * FROM patients WHERE patient_id = ?')
      .get(reqRow.patient_id) as unknown as PatientRow;
    const formattedTime = formatCzDateTime(slotRow.start_time);
    const visitLabel = VISIT_REASON_LABELS[reqRow.visit_reason];

    const emailNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'CONFIRMATION',
      channel: 'EMAIL',
      recipient: patientRow.email,
      subject: `Schválená rezervace termínu (${formattedTime})`,
      message: `Dobrý den, ${patientRow.first_name} ${patientRow.last_name}, sestra schválila vaši žádost (${visitLabel}). Termín ${formattedTime} v Ordinaci MedPoint (Letenské náměstí 14, Praha 7) je závazně rezervován.`,
      scheduled_for: nowIso,
      sent_at: nowIso,
    };
    const smsNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'CONFIRMATION',
      channel: 'SMS',
      recipient: patientRow.phone,
      subject: 'Potvrzení termínu — Ordinace MedPoint',
      message: `Ordinace MedPoint: Vaše rezervace ${formattedTime} byla sestrou schválena.`,
      scheduled_for: nowIso,
      sent_at: nowIso,
    };
    const reminderTime = new Date(
      new Date(slotRow.start_time).getTime() - 24 * 60 * 60 * 1000,
    ).toISOString();
    const reminderNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'REMINDER_24H',
      channel: 'SMS',
      recipient: patientRow.phone,
      subject: 'Připomínka blížící se rezervace (24 h předem)',
      message: `Připomínáme zítřejší návštěvu v Ordinaci MedPoint dne ${formattedTime}.`,
      scheduled_for: reminderTime,
      sent_at: null,
    };

    const insertNotif = db.prepare(`
      INSERT INTO notification_logs (
        notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const n of [emailNotif, smsNotif, reminderNotif]) {
      insertNotif.run(
        n.notification_id,
        n.request_id,
        n.type,
        n.channel,
        n.recipient,
        n.subject,
        n.message,
        n.scheduled_for,
        n.sent_at,
      );
    }

    db.exec('COMMIT');

    const updatedSlot = mapSlot(
      db.prepare('SELECT * FROM appointment_slots WHERE slot_id = ?').get(targetSlotId) as unknown as SlotRow,
    );
    const updatedReq = db
      .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
      .get(requestId) as unknown as RequestRow;

    const enriched: EnrichedBookingRequest = {
      ...mapRequest(updatedReq),
      patient: mapPublicPatient(patientRow),
      slot: updatedSlot,
    };

    options.onUpdate?.(enriched);
    options.onSlotChanged?.(updatedSlot);

    return {
      ok: true,
      booking: enriched,
      notifications: [emailNotif, smsNotif, reminderNotif],
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}

export function rejectBookingRequest(
  db: DatabaseSync,
  requestId: string,
  rejectionReason: string,
  options: {
    now?: Date;
    onUpdate?: (booking: EnrichedBookingRequest) => void;
  } = {},
): NurseDecisionOutcome {
  const trimmedReason = rejectionReason.trim();
  if (trimmedReason.length < 3) {
    return {
      ok: false,
      httpStatus: 422,
      message: 'Uveďte prosím důvod zamítnutí žádosti (minimálně 3 znaky).',
    };
  }

  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const reqRow = db
      .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
      .get(requestId) as RequestRow | undefined;

    if (!reqRow) {
      db.exec('ROLLBACK');
      return { ok: false, httpStatus: 404, message: 'Žádost nebyla nalezena.' };
    }
    if (reqRow.status !== 'PENDING_NURSE') {
      db.exec('ROLLBACK');
      return { ok: false, httpStatus: 409, message: 'Žádost již byla vyřízena.' };
    }

    const processingMs = Math.max(
      1,
      now.getTime() - new Date(reqRow.submitted_at).getTime(),
    );

    db.prepare(`
      UPDATE booking_requests
      SET status = 'REJECTED', rejection_reason = ?, resolved_at = ?, processing_ms = ?
      WHERE request_id = ?
    `).run(trimmedReason, nowIso, processingMs, requestId);

    // Ensure slot is not blocked (AC-05)
    const slotRow = db
      .prepare('SELECT * FROM appointment_slots WHERE slot_id = ?')
      .get(reqRow.requested_slot_id) as SlotRow | undefined;
    const patientRow = db
      .prepare('SELECT * FROM patients WHERE patient_id = ?')
      .get(reqRow.patient_id) as unknown as PatientRow;

    const formattedTime = slotRow ? formatCzDateTime(slotRow.start_time) : '';

    const emailNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'REJECTION',
      channel: 'EMAIL',
      recipient: patientRow.email,
      subject: `Informace k žádosti o termín (${formattedTime})`,
      message: `Dobrý den, ${patientRow.first_name} ${patientRow.last_name}, vaši žádost o termín ${formattedTime} nebylo možné v požadované podobě schválit. Důvod: ${trimmedReason}. Kontaktujte prosím ordinaci telefonicky nebo si vyberte jiný termín.`,
      scheduled_for: nowIso,
      sent_at: nowIso,
    };

    const smsNotif: NotificationLog = {
      notification_id: crypto.randomUUID(),
      request_id: requestId,
      type: 'REJECTION',
      channel: 'SMS',
      recipient: patientRow.phone,
      subject: 'Zamítnutí rezervace — Ordinace MedPoint',
      message: `Ordinace MedPoint: Žádost o termín ${formattedTime} byla zamítnuta. Důvod: ${trimmedReason}`,
      scheduled_for: nowIso,
      sent_at: nowIso,
    };

    const insertNotif = db.prepare(`
      INSERT INTO notification_logs (
        notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const n of [emailNotif, smsNotif]) {
      insertNotif.run(
        n.notification_id,
        n.request_id,
        n.type,
        n.channel,
        n.recipient,
        n.subject,
        n.message,
        n.scheduled_for,
        n.sent_at,
      );
    }

    db.exec('COMMIT');

    const updatedReq = db
      .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
      .get(requestId) as unknown as RequestRow;
    const enriched: EnrichedBookingRequest = {
      ...mapRequest(updatedReq),
      patient: mapPublicPatient(patientRow),
      slot: slotRow ? mapSlot(slotRow) : null,
    };

    options.onUpdate?.(enriched);
    return {
      ok: true,
      booking: enriched,
      notifications: [emailNotif, smsNotif],
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}

export function runReminderScheduler(
  db: DatabaseSync,
  currentSystemTime: Date = new Date(),
): NotificationLog[] {
  const nowMs = currentSystemTime.getTime();
  const windowEndMs = nowMs + 24 * 60 * 60 * 1000;
  const nowIso = currentSystemTime.toISOString();

  const bookedSlots = db
    .prepare("SELECT * FROM appointment_slots WHERE status = 'BOOKED' AND reminder_sent = 0")
    .all() as unknown as SlotRow[];

  const sentList: NotificationLog[] = [];

  for (const slot of bookedSlots) {
    const startMs = new Date(slot.start_time).getTime();
    if (startMs <= windowEndMs && startMs > nowMs && slot.request_id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const reqRow = db
          .prepare('SELECT * FROM booking_requests WHERE request_id = ?')
          .get(slot.request_id) as RequestRow | undefined;
        if (!reqRow) {
          db.exec('ROLLBACK');
          continue;
        }
        const patientRow = db
          .prepare('SELECT * FROM patients WHERE patient_id = ?')
          .get(reqRow.patient_id) as unknown as PatientRow;

        db.prepare('UPDATE appointment_slots SET reminder_sent = 1 WHERE slot_id = ?').run(
          slot.slot_id,
        );

        const existingScheduled = db
          .prepare(
            "SELECT * FROM notification_logs WHERE request_id = ? AND type = 'REMINDER_24H' AND sent_at IS NULL",
          )
          .get(reqRow.request_id) as NotificationLog | undefined;

        if (existingScheduled) {
          db.prepare('UPDATE notification_logs SET sent_at = ? WHERE notification_id = ?').run(
            nowIso,
            existingScheduled.notification_id,
          );
          sentList.push({ ...existingScheduled, sent_at: nowIso });
        } else {
          const notif: NotificationLog = {
            notification_id: crypto.randomUUID(),
            request_id: reqRow.request_id,
            type: 'REMINDER_24H',
            channel: 'SMS',
            recipient: patientRow.phone,
            subject: 'Připomínka blížící se rezervace (24 h předem)',
            message: `Připomínáme návštěvu v Ordinaci MedPoint dne ${formatCzDateTime(slot.start_time)}.`,
            scheduled_for: nowIso,
            sent_at: nowIso,
          };
          db.prepare(`
            INSERT INTO notification_logs (
              notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            notif.notification_id,
            notif.request_id,
            notif.type,
            notif.channel,
            notif.recipient,
            notif.subject,
            notif.message,
            notif.scheduled_for,
            notif.sent_at,
          );
          sentList.push(notif);
        }
        db.exec('COMMIT');
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    }
  }

  return sentList;
}

export function listNotifications(db: DatabaseSync): NotificationLog[] {
  return db
    .prepare('SELECT * FROM notification_logs ORDER BY COALESCE(sent_at, scheduled_for) DESC')
    .all() as unknown as NotificationLog[];
}

export function getMetricsSummary(db: DatabaseSync): MetricsSummary {
  const counts = db
    .prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
        SUM(CASE WHEN status = 'PENDING_NURSE' THEN 1 ELSE 0 END) as pending_nurse,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN requires_manual_approval = 1 THEN 1 ELSE 0 END) as exceptions,
        AVG(CASE WHEN processing_ms IS NOT NULL THEN processing_ms END) as avg_ms
      FROM booking_requests
    `)
    .get() as {
    total: number;
    approved: number | null;
    pending_nurse: number | null;
    rejected: number | null;
    exceptions: number | null;
    avg_ms: number | null;
  };

  const validationErrs = (
    db.prepare('SELECT COUNT(*) as cnt FROM validation_events').get() as { cnt: number }
  ).cnt;

  const remindersSent = (
    db
      .prepare("SELECT COUNT(*) as cnt FROM notification_logs WHERE type = 'REMINDER_24H' AND sent_at IS NOT NULL")
      .get() as { cnt: number }
  ).cnt;

  const total = counts.total || 0;
  const totalAttempts = total + validationErrs;
  const exceptions = counts.exceptions || 0;

  return {
    total_requests: total,
    approved_count: counts.approved || 0,
    pending_nurse_count: counts.pending_nurse || 0,
    rejected_count: counts.rejected || 0,
    validation_error_count: validationErrs,
    exception_rate_pct: total > 0 ? Math.round((exceptions / total) * 1000) / 10 : 0,
    error_rate_pct: totalAttempts > 0 ? Math.round((validationErrs / totalAttempts) * 1000) / 10 : 0,
    avg_processing_ms: counts.avg_ms ? Math.round(counts.avg_ms) : 0,
    reminders_sent_count: remindersSent,
  };
}
