export type VisitReason = 'prevence' | 'akutni' | 'kontrola' | 'jine';

export type BookingStatus =
  | 'NEW'
  | 'VALIDATION_ERROR'
  | 'PENDING_NURSE'
  | 'APPROVED'
  | 'REJECTED';

export type SlotStatus = 'FREE' | 'LOCKED' | 'BOOKED';

export type NotificationType =
  | 'CONFIRMATION'
  | 'REJECTION'
  | 'REMINDER_24H'
  | 'NURSE_ALERT';

export type NotificationChannel = 'EMAIL' | 'SMS' | 'IN_APP';

export interface Patient {
  patient_id: string;
  first_name: string;
  last_name: string;
  birth_number: string;
  birth_number_masked?: string;
  email: string;
  phone: string;
  is_new_patient: boolean;
  created_at: string;
}

export interface AppointmentSlot {
  slot_id: string;
  start_time: string;
  end_time: string;
  status: SlotStatus;
  request_id: string | null;
  reminder_sent: boolean;
}

export interface BookingRequest {
  request_id: string;
  patient_id: string;
  requested_slot_id: string;
  visit_reason: VisitReason;
  patient_note: string;
  requires_manual_approval: boolean;
  exception_reason: string | null;
  status: BookingStatus;
  rejection_reason: string | null;
  submitted_at: string;
  resolved_at: string | null;
  processing_ms?: number | null;
}

export interface NotificationLog {
  notification_id: string;
  request_id: string;
  type: NotificationType;
  channel: NotificationChannel;
  recipient: string;
  subject: string;
  message: string;
  scheduled_for: string;
  sent_at: string | null;
}

export interface ValidationFieldError {
  field:
    | 'first_name'
    | 'last_name'
    | 'birth_number'
    | 'email'
    | 'phone'
    | 'visit_reason'
    | 'requested_slot_id'
    | 'patient_note';
  errorMessage: string;
}

export interface BookingSubmissionInput {
  first_name: string;
  last_name: string;
  birth_number: string;
  email: string;
  phone: string;
  visit_reason: string;
  patient_note?: string;
  requested_slot_id: string;
}

export interface EnrichedBookingRequest extends BookingRequest {
  patient: Omit<Patient, 'birth_number'> & { birth_number_masked: string };
  slot: AppointmentSlot | null;
}

export interface MetricsSummary {
  total_requests: number;
  approved_count: number;
  pending_nurse_count: number;
  rejected_count: number;
  validation_error_count: number;
  exception_rate_pct: number;
  error_rate_pct: number;
  avg_processing_ms: number;
  reminders_sent_count: number;
}

export const VISIT_REASON_LABELS: Record<VisitReason, string> = {
  prevence: 'Preventivní prohlídka',
  kontrola: 'Kontrola / dispenzarizace',
  akutni: 'Akutní obtíže',
  jine: 'Jiný požadavek',
};

export const BOOKING_STATUS_LABELS: Record<BookingStatus, string> = {
  NEW: 'Nová žádost',
  VALIDATION_ERROR: 'Chyba validace',
  PENDING_NURSE: 'Čeká na schválení sestrou',
  APPROVED: 'Schváleno a zapsáno',
  REJECTED: 'Zamítnuto',
};

export const SLOT_STATUS_LABELS: Record<SlotStatus, string> = {
  FREE: 'Volný',
  LOCKED: 'Rezervuje se',
  BOOKED: 'Obsazený',
};
