import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateTriage,
  maskBirthNumber,
  validateBookingPayload,
  validateCzechBirthNumber,
  validateEmail,
  validatePhoneE164,
} from './validation';

test('AC-01: invalid email and missing phone highlight specific fields without losing valid inputs', () => {
  const result = validateBookingPayload({
    first_name: 'Jana',
    last_name: 'Nováková',
    birth_number: '905824/3150',
    email: 'jana-neplatny-email',
    phone: '',
    visit_reason: 'prevence',
    patient_note: '',
    requested_slot_id: 'slot-1',
  });

  assert.equal(result.isValid, false);
  const errorFields = result.errors.map((e) => e.field);
  assert.deepEqual(errorFields, ['email', 'phone']);
});

test('Czech birth number validator checks 6 digits / 3 or 4 digits format', () => {
  assert.equal(validateCzechBirthNumber('850512/1240').valid, true);
  assert.equal(validateCzechBirthNumber('000000/1234').valid, true);
  assert.equal(validateCzechBirthNumber('530101/123').valid, true);
  assert.equal(validateCzechBirthNumber('905824 / 3150').normalized, '905824/3150');

  // Missing slash
  assert.equal(validateCzechBirthNumber('9058243150').valid, false);

  // Wrong digit counts
  assert.equal(validateCzechBirthNumber('85051/1240').valid, false);
  assert.equal(validateCzechBirthNumber('850512/12').valid, false);
  assert.equal(validateCzechBirthNumber('850512/12345').valid, false);
});

test('Phone E.164 and email validators normalize and verify formats', () => {
  const phone = validatePhoneE164('+420 777 123 456');
  assert.equal(phone.valid, true);
  assert.equal(phone.normalized, '+420777123456');

  assert.equal(validatePhoneE164('777123456').valid, false);
  assert.equal(validateEmail('Petr.Svoboda@Email.CZ').normalized, 'petr.svoboda@email.cz');
});

test('AC-04 & AC-05: Triage rules auto-approve standard registered prevention and flag exceptions', () => {
  const autoApproved = evaluateTriage({
    isNewPatient: false,
    visitReason: 'prevence',
    patientNote: '',
  });
  assert.equal(autoApproved.requiresManualApproval, false);
  assert.equal(autoApproved.exceptionReason, null);

  const newPatient = evaluateTriage({
    isNewPatient: true,
    visitReason: 'prevence',
    patientNote: '',
  });
  assert.equal(newPatient.requiresManualApproval, true);
  assert.match(newPatient.exceptionReason ?? '', /Nový pacient/);

  const withNote = evaluateTriage({
    isNewPatient: false,
    visitReason: 'kontrola',
    patientNote: 'Potřebuji potvrzení pro sportovní prohlídku',
  });
  assert.equal(withNote.requiresManualApproval, true);
  assert.match(withNote.exceptionReason ?? '', /nestandardní poznámka/i);

  const acute = evaluateTriage({
    isNewPatient: false,
    visitReason: 'akutni',
    patientNote: '',
  });
  assert.equal(acute.requiresManualApproval, true);
  assert.match(acute.exceptionReason ?? '', /Akutní/);
});

test('maskBirthNumber hides trailing digits', () => {
  assert.equal(maskBirthNumber('850512/1240'), '850512/****');
});
