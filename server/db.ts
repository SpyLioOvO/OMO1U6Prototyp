import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  encryptSensitiveField,
  hasPersistentEncryptionKey,
  hashLookupIdentifier,
} from './crypto.ts';
import { maskBirthNumber, normalizeBirthNumber } from '../src/lib/validation.ts';

export function getDefaultDbPath(): string {
  if (!hasPersistentEncryptionKey()) {
    return ':memory:';
  }
  const dataDir = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  return path.join(dataDir, 'clinic.db');
}

export function createDatabase(dbPath: string = getDefaultDbPath()): DatabaseSync {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS patients (
      patient_id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      birth_number_encrypted TEXT NOT NULL,
      birth_number_hash TEXT NOT NULL UNIQUE,
      birth_number_masked TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      is_new_patient INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS appointment_slots (
      slot_id TEXT PRIMARY KEY,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('FREE', 'LOCKED', 'BOOKED')),
      request_id TEXT,
      reminder_sent INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS booking_requests (
      request_id TEXT PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(patient_id),
      requested_slot_id TEXT NOT NULL REFERENCES appointment_slots(slot_id),
      visit_reason TEXT NOT NULL CHECK (visit_reason IN ('prevence', 'akutni', 'kontrola', 'jine')),
      patient_note TEXT NOT NULL DEFAULT '',
      requires_manual_approval INTEGER NOT NULL DEFAULT 0,
      exception_reason TEXT,
      status TEXT NOT NULL CHECK (status IN ('NEW', 'VALIDATION_ERROR', 'PENDING_NURSE', 'APPROVED', 'REJECTED')),
      rejection_reason TEXT,
      submitted_at TEXT NOT NULL,
      resolved_at TEXT,
      processing_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      notification_id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES booking_requests(request_id),
      type TEXT NOT NULL CHECK (type IN ('CONFIRMATION', 'REJECTION', 'REMINDER_24H', 'NURSE_ALERT')),
      channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'SMS', 'IN_APP')),
      recipient TEXT NOT NULL,
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      sent_at TEXT
    );

    CREATE TABLE IF NOT EXISTS nurse_credentials (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS validation_events (
      event_id TEXT PRIMARY KEY,
      submitted_at TEXT NOT NULL,
      error_count INTEGER NOT NULL,
      fields_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_slots_start ON appointment_slots(start_time);
    CREATE INDEX IF NOT EXISTS idx_requests_status ON booking_requests(status);
    CREATE INDEX IF NOT EXISTS idx_notifications_req ON notification_logs(request_id);
  `);

  return db;
}

function buildLocalDateTime(base: Date, addDays: number, hour: number, minute: number): Date {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + addDays);
  d.setHours(hour, minute, 0, 0);
  return d;
}

export function seedDatabase(db: DatabaseSync, referenceNow: Date = new Date()): void {
  const existingCount = (
    db.prepare('SELECT COUNT(*) as cnt FROM patients').get() as { cnt: number }
  ).cnt;
  if (existingCount > 0) {
    return;
  }

  const nowIso = referenceNow.toISOString();

  // 3 registered patients + 1 newly registered patient with pending nurse exception
  const seedPatients = [
    {
      patient_id: 'pat-0001-jan',
      first_name: 'Jan',
      last_name: 'Novotný',
      birth_number: '850512/1240',
      email: 'jan.novotny@email.cz',
      phone: '+420777123456',
      is_new_patient: 0,
      created_at: new Date(referenceNow.getTime() - 180 * 86400000).toISOString(),
    },
    {
      patient_id: 'pat-0002-petra',
      first_name: 'Petra',
      last_name: 'Dvořáková',
      birth_number: '905824/3150',
      email: 'petra.dvorakova@seznam.cz',
      phone: '+420602345678',
      is_new_patient: 0,
      created_at: new Date(referenceNow.getTime() - 90 * 86400000).toISOString(),
    },
    {
      patient_id: 'pat-0003-karel',
      first_name: 'Karel',
      last_name: 'Svoboda',
      birth_number: '781103/4231',
      email: 'karel.svoboda@centrum.cz',
      phone: '+420608991122',
      is_new_patient: 0,
      created_at: new Date(referenceNow.getTime() - 365 * 86400000).toISOString(),
    },
    {
      patient_id: 'pat-0004-tomas',
      first_name: 'Tomáš',
      last_name: 'Veselý',
      birth_number: '940618/2214',
      email: 'tomas.vesely@gmail.com',
      phone: '+420731554433',
      is_new_patient: 1,
      created_at: new Date(referenceNow.getTime() - 3600000).toISOString(),
    },
  ];

  const insertPatient = db.prepare(`
    INSERT INTO patients (
      patient_id, first_name, last_name,
      birth_number_encrypted, birth_number_hash, birth_number_masked,
      email, phone, is_new_patient, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const p of seedPatients) {
    const normalized = normalizeBirthNumber(p.birth_number);
    insertPatient.run(
      p.patient_id,
      p.first_name,
      p.last_name,
      encryptSensitiveField(p.birth_number),
      hashLookupIdentifier(normalized),
      maskBirthNumber(p.birth_number),
      p.email,
      p.phone,
      p.is_new_patient,
      p.created_at,
    );
  }

  // Generate clinic slots across the next 21 days (always including tomorrow at 10:00 for AC-06!)
  const insertSlot = db.prepare(`
    INSERT INTO appointment_slots (slot_id, start_time, end_time, status, request_id, reminder_sent)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const slotHours: Array<[number, number]> = [
    [8, 0],
    [8, 30],
    [9, 0],
    [9, 30],
    [10, 0],
    [10, 30],
    [11, 0],
    [13, 0],
    [13, 30],
    [14, 0],
    [14, 30],
    [15, 0],
  ];

  let tomorrowTenSlotId = '';
  let pendingCandidateSlotId = '';
  let secondBookedSlotId = '';

  for (let dayOffset = 1; dayOffset <= 21; dayOffset++) {
    const probe = buildLocalDateTime(referenceNow, dayOffset, 9, 0);
    const dayOfWeek = probe.getDay();
    // Always include dayOffset === 1 (tomorrow) for AC-06 even on weekends; otherwise skip Sun/Sat
    if (dayOffset > 1 && (dayOfWeek === 0 || dayOfWeek === 6)) {
      continue;
    }

    for (const [h, m] of slotHours) {
      const start = buildLocalDateTime(referenceNow, dayOffset, h, m);
      const end = new Date(start.getTime() + 30 * 60000);
      const slotId = `slot-d${dayOffset}-${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}`;

      if (dayOffset === 1 && h === 10 && m === 0) {
        tomorrowTenSlotId = slotId;
      } else if (dayOffset === 1 && h === 11 && m === 0) {
        secondBookedSlotId = slotId;
      } else if (dayOffset === 2 && h === 9 && m === 30) {
        pendingCandidateSlotId = slotId;
      }

      insertSlot.run(slotId, start.toISOString(), end.toISOString(), 'FREE', null, 0);
    }
  }

  // Fallback if dayOffset 2 happened to be weekend: pick an afternoon slot so 08:00 stays clearly free
  if (!pendingCandidateSlotId) {
    const firstFree = db
      .prepare("SELECT slot_id FROM appointment_slots WHERE status = 'FREE' AND slot_id != ? ORDER BY start_time LIMIT 1 OFFSET 8")
      .get(tomorrowTenSlotId) as { slot_id: string } | undefined;
    pendingCandidateSlotId = firstFree?.slot_id ?? tomorrowTenSlotId;
  }

  // Seed 1 confirmed booking tomorrow at 10:00 (for AC-06)
  const reqTomorrowId = 'req-seed-tomorrow-1000';
  db.prepare(`
    INSERT INTO booking_requests (
      request_id, patient_id, requested_slot_id, visit_reason, patient_note,
      requires_manual_approval, exception_reason, status, rejection_reason,
      submitted_at, resolved_at, processing_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    reqTomorrowId,
    'pat-0003-karel',
    tomorrowTenSlotId,
    'kontrola',
    '',
    0,
    null,
    'APPROVED',
    null,
    new Date(referenceNow.getTime() - 2 * 86400000).toISOString(),
    new Date(referenceNow.getTime() - 2 * 86400000 + 380).toISOString(),
    380,
  );

  db.prepare(
    "UPDATE appointment_slots SET status = 'BOOKED', request_id = ?, reminder_sent = 0 WHERE slot_id = ?",
  ).run(reqTomorrowId, tomorrowTenSlotId);

  const tomorrowSlot = db
    .prepare('SELECT start_time FROM appointment_slots WHERE slot_id = ?')
    .get(tomorrowTenSlotId) as { start_time: string };

  const reminderScheduledFor = new Date(
    new Date(tomorrowSlot.start_time).getTime() - 24 * 60 * 60 * 1000,
  ).toISOString();

  db.prepare(`
    INSERT INTO notification_logs (
      notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    reqTomorrowId,
    'CONFIRMATION',
    'EMAIL',
    'karel.svoboda@centrum.cz',
    'Potvrzení rezervace — Ordinace MedPoint',
    'Vaše kontrola v Ordinaci MedPoint je potvrzena. Adresa: Letenské náměstí 14, Praha 7.',
    new Date(referenceNow.getTime() - 2 * 86400000).toISOString(),
    new Date(referenceNow.getTime() - 2 * 86400000 + 390).toISOString(),
  );

  db.prepare(`
    INSERT INTO notification_logs (
      notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    reqTomorrowId,
    'REMINDER_24H',
    'SMS',
    '+420608991122',
    'Připomínka blížící se návštěvy',
    'Připomínáme zítřejší návštěvu v Ordinaci MedPoint v 10:00.',
    reminderScheduledFor,
    null,
  );

  // Seed 1 additional booked slot tomorrow 11:00 for Petra
  if (secondBookedSlotId) {
    const reqPetraId = 'req-seed-petra-1100';
    db.prepare(`
      INSERT INTO booking_requests (
        request_id, patient_id, requested_slot_id, visit_reason, patient_note,
        requires_manual_approval, exception_reason, status, rejection_reason,
        submitted_at, resolved_at, processing_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      reqPetraId,
      'pat-0002-petra',
      secondBookedSlotId,
      'prevence',
      '',
      0,
      null,
      'APPROVED',
      null,
      new Date(referenceNow.getTime() - 86400000).toISOString(),
      new Date(referenceNow.getTime() - 86400000 + 420).toISOString(),
      420,
    );
    db.prepare(
      "UPDATE appointment_slots SET status = 'BOOKED', request_id = ?, reminder_sent = 0 WHERE slot_id = ?",
    ).run(reqPetraId, secondBookedSlotId);
  }

  // Seed 1 PENDING_NURSE request so the Nurse Queue has an actionable exception immediately
  const reqPendingId = 'req-seed-pending-tomas';
  db.prepare(`
    INSERT INTO booking_requests (
      request_id, patient_id, requested_slot_id, visit_reason, patient_note,
      requires_manual_approval, exception_reason, status, rejection_reason,
      submitted_at, resolved_at, processing_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    reqPendingId,
    'pat-0004-tomas',
    pendingCandidateSlotId,
    'akutni',
    'Přetrvávající horečka 3 dny, přechod od předchozího praktického lékaře.',
    1,
    'Nový pacient – vstupní prohlídka a založení karty · Akutní obtíže – vyžaduje posouzení priority sestrou · Vyplněna nestandardní poznámka pacienta',
    'PENDING_NURSE',
    null,
    new Date(referenceNow.getTime() - 25 * 60000).toISOString(),
    null,
    null,
  );

  db.prepare(`
    INSERT INTO notification_logs (
      notification_id, request_id, type, channel, recipient, subject, message, scheduled_for, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    reqPendingId,
    'NURSE_ALERT',
    'IN_APP',
    'sestra@medpoint.cz',
    'Nová žádost ke schválení sestrou',
    'Pacient Tomáš Veselý: Nový pacient – vstupní prohlídka a založení karty · Akutní obtíže',
    nowIso,
    nowIso,
  );
}
