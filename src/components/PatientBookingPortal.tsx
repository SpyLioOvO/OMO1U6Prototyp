import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  RefreshCw,
} from 'lucide-react';
import type {
  AppointmentSlot,
  EnrichedBookingRequest,
  NotificationLog,
  ValidationFieldError,
  VisitReason,
} from '../types/domain';
import { VISIT_REASON_LABELS } from '../types/domain';
import {
  formatDayShort,
  formatSlotDateLong,
  formatSlotTime,
  groupSlotsByDay,
} from '../utils/formatters';

interface ConflictState {
  message: string;
  alternatives: AppointmentSlot[];
}

interface SubmissionSuccess {
  booking: EnrichedBookingRequest;
  notifications: NotificationLog[];
}

type DayPeriodFilter = 'all' | 'morning' | 'afternoon';

export const PatientBookingPortal: React.FC = () => {
  const [slots, setSlots] = useState<AppointmentSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const [selectedDayKey, setSelectedDayKey] = useState<string>('');
  const [dayPage, setDayPage] = useState(0);
  const [periodFilter, setPeriodFilter] = useState<DayPeriodFilter>('all');
  const [selectedSlotId, setSelectedSlotId] = useState<string>('');

  // Form fields (preserved across validation errors and slot conflicts per FR-03 & FR-07)
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [birthNumber, setBirthNumber] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [visitReason, setVisitReason] = useState<VisitReason>('prevence');
  const [patientNote, setPatientNote] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [success, setSuccess] = useState<SubmissionSuccess | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const fetchFreeSlots = async () => {
    setLoadingSlots(true);
    setSlotsError(null);
    try {
      const res = await fetch('/api/v1/slots?status=FREE&days=30');
      if (!res.ok) throw new Error('Nepodařilo se načíst volné termíny.');
      const data = (await res.json()) as { slots: AppointmentSlot[] };
      setSlots(data.slots);
      if (data.slots.length > 0) {
        const grouped = groupSlotsByDay(data.slots);
        const firstDay = Array.from(grouped.keys())[0];
        setSelectedDayKey((prev) => (prev && grouped.has(prev) ? prev : firstDay));
      }
    } catch (err) {
      setSlotsError(err instanceof Error ? err.message : 'Chyba načítání termínů.');
    } finally {
      setLoadingSlots(false);
    }
  };

  useEffect(() => {
    void fetchFreeSlots();
  }, []);

  const slotsByDay = useMemo(() => groupSlotsByDay(slots), [slots]);
  const dayKeys = useMemo(() => Array.from(slotsByDay.keys()), [slotsByDay]);

  const activeDaySlots = useMemo(() => {
    const raw = slotsByDay.get(selectedDayKey) ?? [];
    if (periodFilter === 'all') return raw;
    return raw.filter((s) => {
      const hour = new Date(s.start_time).getHours();
      return periodFilter === 'morning' ? hour < 12 : hour >= 12;
    });
  }, [slotsByDay, selectedDayKey, periodFilter]);

  const selectedSlot = useMemo(
    () =>
      slots.find((s) => s.slot_id === selectedSlotId) ??
      conflict?.alternatives.find((s) => s.slot_id === selectedSlotId) ??
      null,
    [slots, conflict, selectedSlotId],
  );

  const clearFieldError = (field: string) => {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFieldErrors({});
    setGeneralError(null);
    setConflict(null);

    try {
      const res = await fetch('/api/v1/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          birth_number: birthNumber,
          email,
          phone,
          visit_reason: visitReason,
          patient_note: patientNote,
          requested_slot_id: selectedSlotId,
        }),
      });

      const body = await res.json();

      if (res.status === 422 && Array.isArray(body.errors)) {
        const errMap: Record<string, string> = {};
        for (const item of body.errors as ValidationFieldError[]) {
          errMap[item.field] = item.errorMessage;
        }
        setFieldErrors(errMap);
        return;
      }

      if (res.status === 409 && body.code === 'SLOT_TAKEN') {
        setConflict({
          message: body.message,
          alternatives: body.alternatives ?? [],
        });
        // Refresh free slots list in background without clearing personal inputs
        void fetchFreeSlots();
        return;
      }

      if (!res.ok) {
        setGeneralError(body.error ?? 'Nepodařilo se odeslat žádost o rezervaci.');
        return;
      }

      setSuccess({
        booking: body.booking as EnrichedBookingRequest,
        notifications: (body.notifications ?? []) as NotificationLog[],
      });
      void fetchFreeSlots();
    } catch {
      setGeneralError('Spojení se serverem selhalo. Zkuste to prosím znovu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSelectAlternative = (altSlot: AppointmentSlot) => {
    setSelectedSlotId(altSlot.slot_id);
    clearFieldError('requested_slot_id');
  };

  const handleRefreshBookingStatus = async () => {
    if (!success) return;
    setCheckingStatus(true);
    try {
      const res = await fetch(`/api/v1/bookings/${success.booking.request_id}/status`);
      if (res.ok) {
        const updated = (await res.json()) as {
          status: EnrichedBookingRequest['status'];
          exception_reason: string | null;
          rejection_reason: string | null;
          slot: AppointmentSlot | null;
          resolved_at: string | null;
        };
        setSuccess((prev) =>
          prev
            ? {
                ...prev,
                booking: {
                  ...prev.booking,
                  status: updated.status,
                  exception_reason: updated.exception_reason,
                  rejection_reason: updated.rejection_reason,
                  slot: updated.slot,
                  resolved_at: updated.resolved_at,
                },
              }
            : null,
        );
      }
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleResetForNewBooking = () => {
    setSuccess(null);
    setConflict(null);
    setFieldErrors({});
    setGeneralError(null);
    setSelectedSlotId('');
    setFirstName('');
    setLastName('');
    setBirthNumber('');
    setEmail('');
    setPhone('');
    setVisitReason('prevence');
    setPatientNote('');
    void fetchFreeSlots();
  };

  if (success) {
    const { booking, notifications } = success;
    const isApproved = booking.status === 'APPROVED';
    const isRejected = booking.status === 'REJECTED';

    return (
      <main className="mx-auto max-w-[820px] px-6 py-10">
        <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
          <div className="flex items-start gap-4">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${
                isApproved
                  ? 'bg-emerald-50 text-emerald-700'
                  : isRejected
                    ? 'bg-rose-50 text-rose-700'
                    : 'bg-amber-50 text-amber-700'
              }`}
            >
              {isApproved ? (
                <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
              ) : isRejected ? (
                <AlertCircle className="h-6 w-6" aria-hidden="true" />
              ) : (
                <Clock className="h-6 w-6" aria-hidden="true" />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-slate-500">
                {isApproved
                  ? 'Potvrzená rezervace'
                  : isRejected
                    ? 'Žádost zamítnuta'
                    : 'Předáno ke schválení sestrou'}
                <span aria-hidden="true"> · </span>
                <span className="font-mono-tabular">{booking.request_id.slice(0, 8)}</span>
              </p>

              <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
                {isApproved
                  ? 'Váš termín v ordinaci je závazně potvrzen'
                  : isRejected
                    ? 'Žádost o termín nebylo možné schválit'
                    : 'Žádost byla zařazena do fronty ke schválení sestrou'}
              </h1>

              <p className="mt-2 text-sm leading-relaxed text-slate-600">
                {isApproved
                  ? 'Rezervace byla zapsána do kalendáře ordinace. Potvrzení s pokyny jsme odeslali na váš e-mail a SMS, 24 hodin před návštěvou vám automaticky zašleme připomínku.'
                  : isRejected
                    ? `Sestra žádost posoudila a zamítla z důvodu: ${booking.rejection_reason ?? 'Nutná individuální domluva.'}`
                    : 'Na základě pravidel triáže vyžaduje vaše žádost krátké posouzení sestrou. Po jejím rozhodnutí vám ihned odešleme potvrzení nebo zdůvodnění.'}
              </p>
            </div>
          </div>

          <dl className="mt-8 grid grid-cols-1 gap-4 border-y border-slate-200 py-6 sm:grid-cols-2">
            <div>
              <dt className="text-xs font-medium text-slate-500">Pacient</dt>
              <dd className="mt-1 text-sm font-semibold text-slate-900">
                {booking.patient.first_name} {booking.patient.last_name}
                {booking.patient.is_new_patient ? ' · Nový pacient v kartotéce' : ' · Registrovaný pacient'}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Požadovaný termín</dt>
              <dd className="mt-1 text-sm font-semibold text-slate-900 tabular-nums">
                {booking.slot
                  ? `${formatSlotDateLong(booking.slot.start_time)}, ${formatSlotTime(booking.slot.start_time)}–${formatSlotTime(booking.slot.end_time)}`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Důvod návštěvy</dt>
              <dd className="mt-1 text-sm text-slate-800">
                {VISIT_REASON_LABELS[booking.visit_reason]}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-slate-500">Adresa ordinace</dt>
              <dd className="mt-1 text-sm text-slate-800">
                Letenské náměstí 14, 170 00 Praha 7
              </dd>
            </div>
          </dl>

          {booking.exception_reason && (
            <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50/70 p-4">
              <p className="text-xs font-semibold text-amber-900">Vyhodnocený důvod triáže pro sestru</p>
              <p className="mt-1 text-sm text-amber-800">{booking.exception_reason}</p>
            </div>
          )}

          {notifications.length > 0 && (
            <div className="mt-6">
              <h2 className="text-xs font-semibold text-slate-500">Zaznamenané zprávy systému</h2>
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
                {notifications.map((n) => (
                  <li key={n.notification_id} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                    <span className="font-medium text-slate-800">{n.subject}</span>
                    <span className="shrink-0 text-xs text-slate-500 font-mono-tabular">
                      {n.channel} · {n.sent_at ? 'Odesláno' : 'Naplánováno 24 h předem'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-8 flex flex-wrap items-center justify-between gap-4">
            {!isApproved && !isRejected && (
              <button
                type="button"
                onClick={handleRefreshBookingStatus}
                disabled={checkingStatus}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw className={`h-4 w-4 ${checkingStatus ? 'animate-spin' : ''}`} aria-hidden="true" />
                Zkontrolovat stav schválení
              </button>
            )}
            <button
              type="button"
              onClick={handleResetForNewBooking}
              className="rounded-lg bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800"
            >
              Vytvořit další rezervaci
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-8 lg:py-10">
      {/* Intro heading */}
      <div className="max-w-3xl">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance]">
          Online rezervace termínu v ordinaci
        </h1>
        <p className="mt-2.5 text-sm text-slate-600 sm:text-base">
          Letenské náměstí 14, Praha 7
          <span aria-hidden="true"> · </span>
          Ordinační hodiny Po–Pá 08:00–15:30
          <span aria-hidden="true"> · </span>
          Okamžité potvrzení standardních prohlídek
        </p>
      </div>

      {/* Main 2-column booking workspace */}
      <div className="mt-8 grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
        {/* Left column: Calendar slot selector (FR-01) */}
        <section
          aria-labelledby="slots-heading"
          className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 id="slots-heading" className="text-lg font-semibold text-slate-900">
                1. Výběr volného termínu
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Aktuální dostupnost z kalendáře ordinace (následujících 30 dní)
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchFreeSlots()}
              aria-label="Obnovit volné termíny"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900"
            >
              <RefreshCw className={`h-4 w-4 ${loadingSlots ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          </div>

          {slotsError && (
            <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
              {slotsError}
            </div>
          )}

          {loadingSlots ? (
            <div className="mt-6 space-y-3" aria-label="Načítání volných termínů">
              <div className="h-14 animate-pulse rounded-lg bg-slate-100" />
              <div className="grid grid-cols-3 gap-2">
                <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
                <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
                <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
              </div>
            </div>
          ) : dayKeys.length === 0 ? (
            <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center">
              <Calendar className="mx-auto h-6 w-6 text-slate-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-slate-800">
                Aktuálně nejsou vypsány žádné volné termíny.
              </p>
            </div>
          ) : (
            <>
              {/* Day picker strip with clean pagination */}
              <div className="mt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-500">Vyberte den</span>
                  {dayKeys.length > 4 && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="Předchozí dny"
                        disabled={dayPage === 0}
                        onClick={() => setDayPage((p) => Math.max(0, p - 1))}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Další dny"
                        disabled={(dayPage + 1) * 4 >= dayKeys.length}
                        onClick={() => setDayPage((p) => p + 1)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                      >
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2" role="tablist" aria-label="Dny s volnými termíny">
                  {dayKeys.slice(dayPage * 4, dayPage * 4 + 4).map((key) => {
                    const { weekday, dateLabel } = formatDayShort(key);
                    const count = slotsByDay.get(key)?.length ?? 0;
                    const active = key === selectedDayKey;
                    return (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setSelectedDayKey(key)}
                        className={`flex flex-col items-center rounded-lg border px-2 py-2 text-center transition-colors ${
                          active
                            ? 'border-teal-700 bg-teal-700 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <span className={`text-[11px] font-medium capitalize ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                          {weekday}
                        </span>
                        <span className="mt-0.5 text-sm font-semibold tabular-nums whitespace-nowrap">
                          {dateLabel}
                        </span>
                        <span className={`mt-0.5 text-[11px] tabular-nums whitespace-nowrap ${active ? 'text-teal-100' : 'text-slate-400'}`}>
                          {count} volných
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Morning / Afternoon segmented filter */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-500 whitespace-nowrap">Časová okna</span>
                <div className="inline-flex rounded-lg bg-slate-100 p-1">
                  {(
                    [
                      ['all', 'Celý den'],
                      ['morning', 'Dopoledne'],
                      ['afternoon', 'Odpoledne'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setPeriodFilter(val)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        periodFilter === val
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Slot time grid */}
              {activeDaySlots.length === 0 ? (
                <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-sm text-slate-600">
                  V tomto časovém bloku již nejsou volné termíny.
                </p>
              ) : (
                <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-3">
                  {activeDaySlots.map((slot) => {
                    const isSelected = slot.slot_id === selectedSlotId;
                    const timeStr = formatSlotTime(slot.start_time);
                    return (
                      <button
                        key={slot.slot_id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedSlotId(slot.slot_id);
                          clearFieldError('requested_slot_id');
                        }}
                        className={`rounded-lg border px-3 py-2.5 text-sm font-semibold tabular-nums transition-colors whitespace-nowrap ${
                          isSelected
                            ? 'border-teal-700 bg-teal-50 text-teal-900 ring-2 ring-teal-700/20'
                            : 'border-slate-200 bg-white text-slate-800 hover:border-teal-600 hover:bg-teal-50/40'
                        }`}
                      >
                        {timeStr}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {fieldErrors.requested_slot_id && (
            <p role="alert" className="mt-3 text-sm font-medium text-rose-600">
              {fieldErrors.requested_slot_id}
            </p>
          )}
        </section>

        {/* Right column: Reservation form (FR-02, FR-03, FR-07) */}
        <section
          aria-labelledby="form-heading"
          className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7"
        >
          <h2 id="form-heading" className="text-lg font-semibold text-slate-900">
            2. Údaje pacienta a důvod návštěvy
          </h2>

          {/* Selected slot summary strip */}
          <div
            className={`mt-4 flex items-center justify-between gap-4 rounded-lg border px-4 py-3 ${
              fieldErrors.requested_slot_id
                ? 'border-rose-300 bg-rose-50/60'
                : selectedSlot
                  ? 'border-teal-200 bg-teal-50/50'
                  : 'border-slate-200 bg-slate-50'
            }`}
          >
            <div className="flex items-center gap-3">
              <Calendar
                className={`h-5 w-5 shrink-0 ${selectedSlot ? 'text-teal-700' : 'text-slate-400'}`}
                aria-hidden="true"
              />
              <div>
                <p className="text-xs font-medium text-slate-500">Vybraný termín</p>
                <p className="text-sm font-semibold text-slate-900 tabular-nums">
                  {selectedSlot
                    ? `${formatSlotDateLong(selectedSlot.start_time)}, ${formatSlotTime(selectedSlot.start_time)}–${formatSlotTime(selectedSlot.end_time)}`
                    : 'Zatím nevybrán — klikněte na volný čas vlevo'}
                </p>
              </div>
            </div>
          </div>

          {/* Conflict banner with immediate alternative free slots (UC-02, AC-03) */}
          {conflict && (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-amber-300 bg-amber-50 p-4"
            >
              <div className="flex items-start gap-3">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" aria-hidden="true" />
                <div className="flex-1">
                  <h3 className="text-sm font-semibold text-amber-950">
                    Původně zvolený termín byl mezitím obsazen
                  </h3>
                  <p className="mt-1 text-sm text-amber-900">{conflict.message}</p>

                  {conflict.alternatives.length > 0 && (
                    <div className="mt-3">
                      <p className="text-xs font-medium text-amber-900">
                        Nejbližší volné náhradní termíny (kliknutím vyberte):
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {conflict.alternatives.map((alt) => {
                          const isPicked = selectedSlotId === alt.slot_id;
                          return (
                            <button
                              key={alt.slot_id}
                              type="button"
                              onClick={() => handleSelectAlternative(alt)}
                              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold tabular-nums transition-colors ${
                                isPicked
                                  ? 'border-teal-700 bg-teal-700 text-white'
                                  : 'border-amber-300 bg-white text-slate-900 hover:border-teal-700'
                              }`}
                            >
                              {formatDayShort(alt.start_time.slice(0, 10)).dateLabel}{' '}
                              {formatSlotTime(alt.start_time)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {generalError && (
            <div role="alert" className="mt-5 rounded-lg border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-800">
              {generalError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="first_name" className="block text-sm font-medium text-slate-700">
                  Křestní jméno <span className="text-rose-600">*</span>
                </label>
                <input
                  id="first_name"
                  name="first_name"
                  type="text"
                  autoComplete="given-name"
                  value={firstName}
                  onChange={(e) => {
                    setFirstName(e.target.value);
                    clearFieldError('first_name');
                  }}
                  aria-invalid={Boolean(fieldErrors.first_name)}
                  placeholder="např. Jan"
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.first_name
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                />
                {fieldErrors.first_name && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.first_name}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="last_name" className="block text-sm font-medium text-slate-700">
                  Příjmení <span className="text-rose-600">*</span>
                </label>
                <input
                  id="last_name"
                  name="last_name"
                  type="text"
                  autoComplete="family-name"
                  value={lastName}
                  onChange={(e) => {
                    setLastName(e.target.value);
                    clearFieldError('last_name');
                  }}
                  aria-invalid={Boolean(fieldErrors.last_name)}
                  placeholder="např. Novotný"
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.last_name
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                />
                {fieldErrors.last_name && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.last_name}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="birth_number" className="block text-sm font-medium text-slate-700">
                  Rodné číslo <span className="text-rose-600">*</span>
                </label>
                <input
                  id="birth_number"
                  name="birth_number"
                  type="text"
                  value={birthNumber}
                  onChange={(e) => {
                    setBirthNumber(e.target.value);
                    clearFieldError('birth_number');
                  }}
                  aria-invalid={Boolean(fieldErrors.birth_number)}
                  placeholder="850512/1240"
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm font-mono-tabular text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.birth_number
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                />
                {fieldErrors.birth_number ? (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.birth_number}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-slate-500">
                    Formát: 6 číslic, lomítko a 3 nebo 4 číslice (např. 850512/1240).
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="visit_reason" className="block text-sm font-medium text-slate-700">
                  Důvod návštěvy <span className="text-rose-600">*</span>
                </label>
                <select
                  id="visit_reason"
                  name="visit_reason"
                  value={visitReason}
                  onChange={(e) => {
                    setVisitReason(e.target.value as VisitReason);
                    clearFieldError('visit_reason');
                  }}
                  aria-invalid={Boolean(fieldErrors.visit_reason)}
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.visit_reason
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                >
                  <option value="prevence">Preventivní prohlídka</option>
                  <option value="kontrola">Kontrola / dispenzarizace</option>
                  <option value="akutni">Akutní obtíže</option>
                  <option value="jine">Jiný požadavek</option>
                </select>
                {fieldErrors.visit_reason && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.visit_reason}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="email" className="block text-sm font-medium text-slate-700">
                  E-mail <span className="text-rose-600">*</span>
                </label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    clearFieldError('email');
                  }}
                  aria-invalid={Boolean(fieldErrors.email)}
                  placeholder="jan.novotny@email.cz"
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.email
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                />
                {fieldErrors.email && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.email}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="phone" className="block text-sm font-medium text-slate-700">
                  Telefon (formát E.164) <span className="text-rose-600">*</span>
                </label>
                <input
                  id="phone"
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    clearFieldError('phone');
                  }}
                  aria-invalid={Boolean(fieldErrors.phone)}
                  placeholder="+420777123456"
                  className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm font-mono-tabular text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                    fieldErrors.phone
                      ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                      : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                  }`}
                />
                {fieldErrors.phone && (
                  <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                    {fieldErrors.phone}
                  </p>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="patient_note" className="block text-sm font-medium text-slate-700">
                Doplňující poznámka (volitelné)
              </label>
              <textarea
                id="patient_note"
                name="patient_note"
                rows={3}
                value={patientNote}
                onChange={(e) => {
                  setPatientNote(e.target.value);
                  clearFieldError('patient_note');
                }}
                aria-invalid={Boolean(fieldErrors.patient_note)}
                placeholder="Např. žádost o výpis ze zdravotní dokumentace nebo popis obtíží…"
                className={`mt-1.5 block w-full rounded-lg border px-3.5 py-2.5 text-sm text-slate-900 transition-colors focus:outline-none focus:ring-2 ${
                  fieldErrors.patient_note
                    ? 'border-rose-500 bg-rose-50/40 focus:border-rose-600 focus:ring-rose-500/20'
                    : 'border-slate-300 bg-white focus:border-teal-700 focus:ring-teal-700/20'
                }`}
              />
              {fieldErrors.patient_note ? (
                <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
                  {fieldErrors.patient_note}
                </p>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  Standardní preventivní prohlídky bez poznámky jsou schváleny automaticky. Vyplnění poznámky, akutní obtíže nebo první registrace předá žádost k posouzení sestře.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-3 border-t border-slate-100 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-500">
                Registrovaný pacient pro test: <span className="font-mono-tabular text-slate-700">Jan Novotný · 850512/1240</span>
              </p>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center rounded-lg bg-teal-700 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {submitting ? 'Ověřuji údaje a termín…' : 'Odeslat žádost o rezervaci'}
              </button>
            </div>
          </form>
        </section>
      </div>
    </main>
  );
};
