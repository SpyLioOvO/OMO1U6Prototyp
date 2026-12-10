import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, seedDatabase } from './db';
import {
  approveBookingRequest,
  listSlots,
  rejectBookingRequest,
  runReminderScheduler,
  searchPatients,
  submitBooking,
} from './bookingService';

function setupTestDb(now = new Date('2026-12-03T10:00:00.000Z')) {
  const db = createDatabase(':memory:');
  seedDatabase(db, now);
  return { db, now };
}

test('AC-02: new birth number automatically creates patient with is_new_patient=true and routes to nurse queue', () => {
  const { db, now } = setupTestDb();
  const freeSlots = listSlots(db, { status: 'FREE', now });
  assert.ok(freeSlots.length > 0);

  const outcome = submitBooking(
    db,
    {
      first_name: 'Lucie',
      last_name: 'Kráľová',
      birth_number: '920315/4455',
      email: 'lucie.kralova@email.cz',
      phone: '+420775112233',
      visit_reason: 'prevence',
      patient_note: '',
      requested_slot_id: freeSlots[0].slot_id,
    },
    { now },
  );

  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.booking.patient.is_new_patient, true);
    assert.equal(outcome.booking.requires_manual_approval, true);
    assert.equal(outcome.booking.status, 'PENDING_NURSE');
    assert.match(outcome.booking.exception_reason ?? '', /Nový pacient/);
  }

  const found = searchPatients(db, { birth_number: '920315/4455' });
  assert.equal(found.length, 1);
  assert.equal(found[0].is_new_patient, true);
});

test('AC-04: standard registered patient prevention booking auto-approves and books slot', () => {
  const { db, now } = setupTestDb();
  const freeSlots = listSlots(db, { status: 'FREE', now });

  const outcome = submitBooking(
    db,
    {
      first_name: 'Jan',
      last_name: 'Novotný',
      birth_number: '850512/1240',
      email: 'jan.novotny@email.cz',
      phone: '+420777123456',
      visit_reason: 'prevence',
      patient_note: '',
      requested_slot_id: freeSlots[0].slot_id,
    },
    { now },
  );

  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.booking.status, 'APPROVED');
    assert.equal(outcome.booking.requires_manual_approval, false);
    assert.equal(outcome.booking.slot?.status, 'BOOKED');
    assert.ok(outcome.notifications.some((n) => n.type === 'CONFIRMATION'));
    assert.ok(outcome.notifications.some((n) => n.type === 'REMINDER_24H'));
  }
});

test('AC-03: concurrent bookings for the same free slot allow only one and return alternatives for second', () => {
  const { db, now } = setupTestDb();
  const freeSlots = listSlots(db, { status: 'FREE', now });
  const contestedSlotId = freeSlots[0].slot_id;

  const first = submitBooking(
    db,
    {
      first_name: 'Jan',
      last_name: 'Novotný',
      birth_number: '850512/1240',
      email: 'jan.novotny@email.cz',
      phone: '+420777123456',
      visit_reason: 'prevence',
      patient_note: '',
      requested_slot_id: contestedSlotId,
    },
    { now },
  );

  const second = submitBooking(
    db,
    {
      first_name: 'Petra',
      last_name: 'Dvořáková',
      birth_number: '905824/3150',
      email: 'petra.dvorakova@seznam.cz',
      phone: '+420602345678',
      visit_reason: 'kontrola',
      patient_note: '',
      requested_slot_id: contestedSlotId,
    },
    { now },
  );

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  if (!second.ok && second.code === 'SLOT_TAKEN') {
    assert.equal(second.httpStatus, 409);
    assert.ok(second.alternatives.length > 0);
    assert.ok(second.alternatives.every((s) => s.slot_id !== contestedSlotId && s.status === 'FREE'));
  }
});

test('AC-05: nurse approval books slot and sends confirmation; nurse rejection keeps slot free and sends reason', () => {
  const { db, now } = setupTestDb();
  const freeSlots = listSlots(db, { status: 'FREE', now });
  const slotA = freeSlots[0].slot_id;
  const slotB = freeSlots[1].slot_id;

  const pendingA = submitBooking(
    db,
    {
      first_name: 'Jan',
      last_name: 'Novotný',
      birth_number: '850512/1240',
      email: 'jan.novotny@email.cz',
      phone: '+420777123456',
      visit_reason: 'prevence',
      patient_note: 'Potřebuji i potvrzení na řidičský průkaz',
      requested_slot_id: slotA,
    },
    { now },
  );

  const pendingB = submitBooking(
    db,
    {
      first_name: 'Petra',
      last_name: 'Dvořáková',
      birth_number: '905824/3150',
      email: 'petra.dvorakova@seznam.cz',
      phone: '+420602345678',
      visit_reason: 'prevence',
      patient_note: 'Žádost o výpis ze zdravotní dokumentace',
      requested_slot_id: slotB,
    },
    { now },
  );

  assert.equal(pendingA.ok, true);
  assert.equal(pendingB.ok, true);
  if (!pendingA.ok || !pendingB.ok) return;

  const approved = approveBookingRequest(db, pendingA.booking.request_id, { now });
  assert.equal(approved.ok, true);
  if (approved.ok) {
    assert.equal(approved.booking.status, 'APPROVED');
    assert.equal(approved.booking.slot?.status, 'BOOKED');
    assert.ok(approved.notifications.some((n) => n.type === 'CONFIRMATION'));
  }

  const rejected = rejectBookingRequest(
    db,
    pendingB.booking.request_id,
    'Pro výpis je nutná osobní návštěva mimo preventivní blok.',
    { now },
  );
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.booking.status, 'REJECTED');
    assert.equal(rejected.booking.slot?.status, 'FREE');
    assert.ok(rejected.notifications.some((n) => n.type === 'REJECTION'));
  }
});

test('AC-06: 24h reminder scheduler sends reminder when system clock reaches 24h before appointment', () => {
  const seedNow = new Date('2026-12-03T09:00:00.000Z');
  const { db } = setupTestDb(seedNow);

  // Tomorrow 10:00 local time slot is seeded as BOOKED with reminder_sent = 0
  const bookedTomorrow = listSlots(db, { status: 'BOOKED', now: seedNow })[0];
  assert.ok(bookedTomorrow);
  assert.equal(bookedTomorrow.reminder_sent, false);

  // Simulated clock at exact 24h before tomorrow's slot
  const at24hBefore = new Date(new Date(bookedTomorrow.start_time).getTime() - 24 * 60 * 60 * 1000);
  const sent = runReminderScheduler(db, at24hBefore);

  assert.ok(sent.length >= 1);
  assert.ok(sent.some((n) => n.type === 'REMINDER_24H' && n.sent_at !== null));

  const updatedSlots = listSlots(db, { status: 'BOOKED', now: seedNow });
  assert.equal(updatedSlots[0].reminder_sent, true);
});
