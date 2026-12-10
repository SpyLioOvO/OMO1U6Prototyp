import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  Lock,
  Plus,
  Search,
  Users,
  X,
} from 'lucide-react';
import type {
  AppointmentSlot,
  EnrichedBookingRequest,
  MetricsSummary,
  NotificationLog,
  Patient,
} from '../types/domain';
import {
  BOOKING_STATUS_LABELS,
  SLOT_STATUS_LABELS,
  VISIT_REASON_LABELS,
} from '../types/domain';
import {
  formatDateTimeCompact,
  formatSlotDateLong,
  formatSlotTime,
} from '../utils/formatters';

type NurseTab = 'queue' | 'calendar' | 'patients' | 'notifications';

interface NursePortalProps {
  token: string | null;
  onAuthenticated: (token: string) => void;
}

export const NursePortal: React.FC<NursePortalProps> = ({ token, onAuthenticated }) => {
  const [authStatusLoading, setAuthStatusLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<NurseTab>('queue');
  const [requests, setRequests] = useState<EnrichedBookingRequest[]>([]);
  const [slots, setSlots] = useState<AppointmentSlot[]>([]);
  const [patients, setPatients] = useState<Array<Omit<Patient, 'birth_number'> & { birth_number_masked: string }>>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [metrics, setMetrics] = useState<MetricsSummary | null>(null);

  const [queueFilter, setQueueFilter] = useState<'PENDING_NURSE' | 'ALL'>('PENDING_NURSE');
  const [patientQuery, setPatientQuery] = useState('');
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [newSlotStart, setNewSlotStart] = useState('');
  const [schedulerFeedback, setSchedulerFeedback] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      setAuthStatusLoading(true);
      try {
        const res = await fetch('/api/v1/auth/status');
        if (res.ok && active) {
          const data = (await res.json()) as { needsSetup: boolean };
          setNeedsSetup(data.needsSetup);
        }
      } finally {
        if (active) setAuthStatusLoading(false);
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, [token]);

  const authedFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      if (!token) throw new Error('Chybí přihlášení.');
      return fetch(url, {
        ...init,
        headers: {
          ...(init?.headers ?? {}),
          Authorization: `Bearer ${token}`,
        },
      });
    },
    [token],
  );

  const loadNurseData = useCallback(async () => {
    if (!token) return;
    const [reqRes, slotRes, patRes, notifRes, metRes] = await Promise.all([
      authedFetch('/api/v1/nurse/requests'),
      fetch('/api/v1/slots?days=30'),
      authedFetch(`/api/v1/patients/search?q=${encodeURIComponent(patientQuery)}`),
      authedFetch('/api/v1/notifications'),
      authedFetch('/api/v1/metrics'),
    ]);

    if (reqRes.ok) {
      const d = (await reqRes.json()) as { requests: EnrichedBookingRequest[] };
      setRequests(d.requests);
    }
    if (slotRes.ok) {
      const d = (await slotRes.json()) as { slots: AppointmentSlot[] };
      setSlots(d.slots);
    }
    if (patRes.ok) {
      const d = (await patRes.json()) as {
        patients: Array<Omit<Patient, 'birth_number'> & { birth_number_masked: string }>;
      };
      setPatients(d.patients);
    }
    if (notifRes.ok) {
      const d = (await notifRes.json()) as { notifications: NotificationLog[] };
      setNotifications(d.notifications);
    }
    if (metRes.ok) {
      const d = (await metRes.json()) as { metrics: MetricsSummary };
      setMetrics(d.metrics);
    }
  }, [token, authedFetch, patientQuery]);

  useEffect(() => {
    if (!token) return;
    void loadNurseData();
  }, [token, loadNurseData]);

  // Real-time WebSocket push connection for Nurse queue & slot updates (FR-09)
  useEffect(() => {
    if (!token) return;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws/nurse`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as { type: string; payload?: unknown };
        if (msg.type === 'connected') {
          setWsConnected(true);
        } else if (msg.type === 'nurse:alert' && msg.payload) {
          const incoming = msg.payload as EnrichedBookingRequest;
          setRequests((prev) => {
            if (prev.some((r) => r.request_id === incoming.request_id)) return prev;
            return [incoming, ...prev];
          });
          void loadNurseData();
        } else if (msg.type === 'booking:updated' && msg.payload) {
          const updated = msg.payload as EnrichedBookingRequest;
          setRequests((prev) =>
            prev.map((r) => (r.request_id === updated.request_id ? updated : r)),
          );
          void loadNurseData();
        } else if (msg.type === 'slot:updated' && msg.payload) {
          const updatedSlot = msg.payload as AppointmentSlot;
          setSlots((prev) => {
            const exists = prev.some((s) => s.slot_id === updatedSlot.slot_id);
            if (exists) {
              return prev.map((s) => (s.slot_id === updatedSlot.slot_id ? updatedSlot : s));
            }
            return [...prev, updatedSlot].sort(
              (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime(),
            );
          });
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      setWsConnected(false);
    };

    return () => {
      ws.close();
      wsRef.current = null;
    };
  }, [token, loadNurseData]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    if (needsSetup) {
      if (password.trim().length < 6) {
        setAuthError('Heslo musí mít alespoň 6 znaků.');
        return;
      }
      if (password !== confirmPassword) {
        setAuthError('Zadaná hesla se neshodují.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = needsSetup ? '/api/v1/auth/setup' : '/api/v1/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const body = await res.json();
      if (!res.ok) {
        setAuthError(body.error ?? 'Přihlášení se nezdařilo.');
        return;
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(body.token as string);
    } catch {
      setAuthError('Chyba komunikace se serverem.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleApprove = async (requestId: string) => {
    setActionBusyId(requestId);
    setActionFeedback(null);
    try {
      const res = await authedFetch(`/api/v1/nurse/requests/${requestId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const body = await res.json();
      if (!res.ok) {
        setActionFeedback({ type: 'err', text: body.error ?? 'Schválení se nezdařilo.' });
        return;
      }
      setActionFeedback({
        type: 'ok',
        text: 'Žádost byla schválena, termín zapsán do kalendáře a pacientovi bylo odesláno potvrzení.',
      });
      await loadNurseData();
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRejectSubmit = async (requestId: string) => {
    setActionBusyId(requestId);
    setActionFeedback(null);
    try {
      const res = await authedFetch(`/api/v1/nurse/requests/${requestId}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rejection_reason: rejectionReason }),
      });
      const body = await res.json();
      if (!res.ok) {
        setActionFeedback({ type: 'err', text: body.error ?? 'Zamítnutí se nezdařilo.' });
        return;
      }
      setRejectingId(null);
      setRejectionReason('');
      setActionFeedback({
        type: 'ok',
        text: 'Žádost byla zamítnuta, termín zůstal volný a pacientovi bylo odesláno oznámení s důvodem.',
      });
      await loadNurseData();
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCreateSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSlotStart) return;
    setActionFeedback(null);
    const res = await authedFetch('/api/v1/slots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start_time: new Date(newSlotStart).toISOString(), duration_minutes: 30 }),
    });
    if (res.ok) {
      setNewSlotStart('');
      setActionFeedback({ type: 'ok', text: 'Nový volný termín byl přidán do kalendáře ordinace.' });
      await loadNurseData();
    }
  };

  const handleRunReminders = async (simulateTomorrowMorning: boolean) => {
    setSchedulerFeedback(null);
    const body = simulateTomorrowMorning
      ? {
          // Simulate clock 24h before tomorrow's 10:00 booked slot (today at 10:05 or current+1h)
          simulated_time: (() => {
            const booked = slots.find((s) => s.status === 'BOOKED' && !s.reminder_sent);
            if (!booked) return new Date().toISOString();
            return new Date(new Date(booked.start_time).getTime() - 23.9 * 60 * 60 * 1000).toISOString();
          })(),
        }
      : {};

    const res = await authedFetch('/api/v1/scheduler/run-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const data = (await res.json()) as { sentCount: number };
      setSchedulerFeedback(
        data.sentCount > 0
          ? `Plánovač odeslal ${data.sentCount} připomínku(y) pacientům (24 h před termínem).`
          : 'Žádné nadcházející rezervace aktuálně nevyžadují odeslání 24h připomínky.',
      );
      await loadNurseData();
    }
  };

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'PENDING_NURSE').length,
    [requests],
  );

  const visibleRequests = useMemo(() => {
    if (queueFilter === 'PENDING_NURSE') {
      return requests.filter((r) => r.status === 'PENDING_NURSE');
    }
    return requests;
  }, [requests, queueFilter]);

  // --- Auth Gate Screen (NFR-03) ---
  if (!token) {
    return (
      <main className="mx-auto max-w-[460px] px-6 py-16">
        <div className="rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>

          <h1 className="mt-4 text-xl font-bold text-slate-900">
            {authStatusLoading
              ? 'Ověřování přístupu…'
              : needsSetup
                ? 'Prvotní nastavení hesla sestry'
                : 'Přihlášení do rozhraní sestry'}
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            {needsSetup
              ? 'Rozhraní sestry je chráněno autentizací role. Zvolte prosím heslo pro zabezpečení přístupu ke kartotéce a frontě výjimek.'
              : 'Pro zobrazení fronty výjimek, kartotéky pacientů a kalendáře zadejte přístupové heslo ordinace.'}
          </p>

          {authError && (
            <div role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
              {authError}
            </div>
          )}

          {!authStatusLoading && (
            <form onSubmit={handleAuthSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="nurse_password" className="block text-sm font-medium text-slate-700">
                  {needsSetup ? 'Nové heslo sestry (min. 6 znaků)' : 'Heslo sestry'}
                </label>
                <input
                  id="nurse_password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
                />
              </div>

              {needsSetup && (
                <div>
                  <label htmlFor="nurse_password_confirm" className="block text-sm font-medium text-slate-700">
                    Potvrzení hesla
                  </label>
                  <input
                    id="nurse_password_confirm"
                    type="password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
              >
                {authSubmitting
                  ? 'Ověřuji…'
                  : needsSetup
                    ? 'Uložit heslo a vstoupit'
                    : 'Přihlásit se'}
              </button>
            </form>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1280px] px-6 py-8">
      {/* Workspace Header & Tab Bar */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Rozhraní sestry a správa ordinace
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Posuzování výjimek triáže · Online kartotéka pacientů · Kalendář ordinace
            {wsConnected ? ' · Živé spojení aktivní' : ''}
          </p>
        </div>

        <div
          className="inline-flex w-fit max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1"
          role="tablist"
          aria-label="Sekce rozhraní sestry"
        >
          {(
            [
              ['queue', `Fronta výjimek (${pendingCount})`, AlertTriangle],
              ['calendar', 'Kalendář ordinace', Calendar],
              ['patients', 'Kartotéka pacientů', Users],
              ['notifications', 'Notifikace a metriky', Bell],
            ] as const
          ).map(([id, label, Icon]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(id)}
                className={`inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {actionFeedback && (
        <div
          role="status"
          className={`mt-5 rounded-lg border px-4 py-3 text-sm font-medium ${
            actionFeedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {actionFeedback.text}
        </div>
      )}

      {/* TAB 1: Nurse Exception Queue (FR-09, FR-10, FR-11, UC-03, AC-05) */}
      {activeTab === 'queue' && (
        <section className="mt-6" aria-label="Fronta žádostí ke schválení">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setQueueFilter('PENDING_NURSE')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  queueFilter === 'PENDING_NURSE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Čekající na schválení ({pendingCount})
              </button>
              <button
                type="button"
                onClick={() => setQueueFilter('ALL')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                  queueFilter === 'ALL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                Všechny žádosti ({requests.length})
              </button>
            </div>
          </div>

          {visibleRequests.length === 0 ? (
            <div className="mt-6 rounded-xl border border-slate-200 bg-white p-10 text-center">
              <Check className="mx-auto h-7 w-7 text-emerald-600" aria-hidden="true" />
              <h2 className="mt-3 text-base font-semibold text-slate-900">
                Fronta výjimek je prázdná
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                Všechny nestandardní žádosti o termín již byly posouzeny.
              </p>
            </div>
          ) : (
            <div className="mt-5 space-y-4">
              {visibleRequests.map((req) => {
                const isPending = req.status === 'PENDING_NURSE';
                const isRejectingThis = rejectingId === req.request_id;
                return (
                  <article
                    key={req.request_id}
                    className="rounded-xl border border-slate-200 bg-white p-6"
                  >
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span
                            className={`font-semibold ${
                              req.status === 'PENDING_NURSE'
                                ? 'text-amber-700'
                                : req.status === 'APPROVED'
                                  ? 'text-emerald-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {BOOKING_STATUS_LABELS[req.status]}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{VISIT_REASON_LABELS[req.visit_reason]}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            Přijato {formatDateTimeCompact(req.submitted_at)}
                          </span>
                        </div>

                        <h2 className="mt-1.5 text-lg font-bold text-slate-900">
                          {req.patient.first_name} {req.patient.last_name}
                          <span className="ml-2 text-sm font-normal text-slate-500 font-mono-tabular">
                            {req.patient.birth_number_masked}
                          </span>
                        </h2>

                        <p className="mt-1 text-sm text-slate-600">
                          {req.patient.email}
                          <span aria-hidden="true"> · </span>
                          <span className="font-mono-tabular">{req.patient.phone}</span>
                          <span aria-hidden="true"> · </span>
                          <span>
                            {req.patient.is_new_patient ? 'Nový pacient (vstupní registrace)' : 'Registrovaný pacient'}
                          </span>
                        </p>

                        <div className="mt-4 grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-2">
                          <div>
                            <p className="text-xs font-medium text-slate-500">Požadovaný termín</p>
                            <p className="mt-0.5 text-sm font-semibold text-slate-900 tabular-nums">
                              {req.slot
                                ? `${formatSlotDateLong(req.slot.start_time)}, ${formatSlotTime(req.slot.start_time)}–${formatSlotTime(req.slot.end_time)}`
                                : '—'}
                            </p>
                          </div>
                          <div>
                            <p className="text-xs font-medium text-slate-500">Poznámka pacienta</p>
                            <p className="mt-0.5 text-sm text-slate-800">
                              {req.patient_note || 'Bez doplňující poznámky'}
                            </p>
                          </div>
                        </div>

                        {req.exception_reason && (
                          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3">
                            <p className="text-xs font-semibold text-amber-950">Důvod výjimky pro posouzení</p>
                            <p className="mt-0.5 text-sm text-amber-900">{req.exception_reason}</p>
                          </div>
                        )}

                        {req.rejection_reason && (
                          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50/70 px-4 py-3">
                            <p className="text-xs font-semibold text-rose-950">Důvod zamítnutí</p>
                            <p className="mt-0.5 text-sm text-rose-900">{req.rejection_reason}</p>
                          </div>
                        )}
                      </div>

                      {isPending && (
                        <div className="flex shrink-0 flex-col gap-2 lg:w-56">
                          <button
                            type="button"
                            disabled={actionBusyId === req.request_id}
                            onClick={() => void handleApprove(req.request_id)}
                            className="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-60 whitespace-nowrap"
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                            Schválit a zapsat
                          </button>

                          {!isRejectingThis ? (
                            <button
                              type="button"
                              disabled={actionBusyId === req.request_id}
                              onClick={() => {
                                setRejectingId(req.request_id);
                                setRejectionReason('');
                              }}
                              className="inline-flex items-center justify-center gap-2 rounded-lg border border-rose-300 bg-white px-4 py-2.5 text-sm font-semibold text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-60 whitespace-nowrap"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                              Zamítnout
                            </button>
                          ) : (
                            <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-3">
                              <label
                                htmlFor={`reject-${req.request_id}`}
                                className="block text-xs font-medium text-slate-700"
                              >
                                Důvod zamítnutí pro pacienta
                              </label>
                              <textarea
                                id={`reject-${req.request_id}`}
                                rows={2}
                                value={rejectionReason}
                                onChange={(e) => setRejectionReason(e.target.value)}
                                placeholder="Např. Nutná osobní telefonická domluva…"
                                className="mt-1.5 block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-rose-600 focus:outline-none"
                              />
                              <div className="mt-2 flex gap-2">
                                <button
                                  type="button"
                                  disabled={actionBusyId === req.request_id}
                                  onClick={() => void handleRejectSubmit(req.request_id)}
                                  className="flex-1 rounded-md bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                                >
                                  Potvrdit zamítnutí
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRejectingId(null)}
                                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
                                >
                                  Zrušit
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Clinic Calendar (FR-12) */}
      {activeTab === 'calendar' && (
        <section className="mt-6 space-y-6" aria-label="Kalendář ordinace">
          <form
            onSubmit={handleCreateSlot}
            className="flex flex-wrap items-end justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5"
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900">Přidat nový ordinační termín</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Vytvoří volné 30minutové okno v kalendáři ordinace.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label htmlFor="new_slot_start" className="sr-only">
                  Datum a čas začátku
                </label>
                <input
                  id="new_slot_start"
                  type="datetime-local"
                  value={newSlotStart}
                  onChange={(e) => setNewSlotStart(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-tabular text-slate-900"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Přidat termín
              </button>
            </div>
          </form>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Datum a čas</th>
                    <th className="px-4 py-3">Stav slotu</th>
                    <th className="px-4 py-3">Navázaná žádost</th>
                    <th className="px-4 py-3 text-right">24h připomínka</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {slots.slice(0, 48).map((slot) => (
                    <tr key={slot.slot_id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-medium text-slate-900 font-mono-tabular">
                        {formatDateTimeCompact(slot.start_time)} – {formatSlotTime(slot.end_time)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-xs font-semibold ${
                            slot.status === 'BOOKED'
                              ? 'text-teal-700'
                              : slot.status === 'FREE'
                                ? 'text-emerald-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {SLOT_STATUS_LABELS[slot.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 font-mono-tabular">
                        {slot.request_id ? slot.request_id.slice(0, 14) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right text-xs text-slate-600">
                        {slot.status === 'BOOKED'
                          ? slot.reminder_sent
                            ? 'Odeslána'
                            : 'Naplánována'
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: Patient Registry (FR-04, FR-05, NFR-03) */}
      {activeTab === 'patients' && (
        <section className="mt-6 space-y-5" aria-label="Online kartotéka pacientů">
          <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Online kartotéka pacientů</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Rodná čísla jsou uložena šifrovaně (AES-256-GCM) a zobrazují se v maskovaném tvaru.
              </p>
            </div>
            <div className="relative w-full sm:w-80">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="Hledat pacienta podle rodného čísla nebo jména"
                value={patientQuery}
                onChange={(e) => setPatientQuery(e.target.value)}
                placeholder="Hledat jméno, e-mail nebo RČ…"
                className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Jméno a příjmení</th>
                    <th className="px-4 py-3">Rodné číslo</th>
                    <th className="px-4 py-3">E-mail</th>
                    <th className="px-4 py-3">Telefon</th>
                    <th className="px-4 py-3">Typ záznamu</th>
                    <th className="px-4 py-3 text-right">Založeno</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {patients.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">
                        Nebyl nalezen žádný odpovídající pacient.
                      </td>
                    </tr>
                  ) : (
                    patients.map((p) => (
                      <tr key={p.patient_id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {p.first_name} {p.last_name}
                        </td>
                        <td className="px-4 py-3 font-mono-tabular text-slate-700">
                          {p.birth_number_masked}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{p.email}</td>
                        <td className="px-4 py-3 font-mono-tabular text-slate-700">{p.phone}</td>
                        <td className="px-4 py-3 text-xs font-medium">
                          <span className={p.is_new_patient ? 'text-amber-700' : 'text-emerald-700'}>
                            {p.is_new_patient ? 'Nový pacient' : 'Registrovaný pacient'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-xs text-slate-500 font-mono-tabular">
                          {formatDateTimeCompact(p.created_at)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: Notifications & FR-15 Metrics + AC-06 Scheduler */}
      {activeTab === 'notifications' && (
        <section className="mt-6 space-y-6" aria-label="Notifikace a metriky procesu">
          {metrics && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Celkem žádostí</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {metrics.total_requests}
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Schváleno: {metrics.approved_count} · Zamítnuto: {metrics.rejected_count}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Podíl výjimek (triáž)</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {metrics.exception_rate_pct} %
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Čeká na sestru: {metrics.pending_nurse_count}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Průměrná doba vyřízení</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {metrics.avg_processing_ms < 1000
                    ? `${metrics.avg_processing_ms} ms`
                    : `${Math.round(metrics.avg_processing_ms / 1000)} s`}
                </p>
                <p className="mt-1 text-xs text-slate-500">Cíl NFR-01: automatika do 2 s</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <p className="text-xs font-medium text-slate-500">Chybovost validace</p>
                <p className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">
                  {metrics.error_rate_pct} %
                </p>
                <p className="mt-1 text-xs text-slate-500 tabular-nums">
                  Záchytů chybných dat: {metrics.validation_error_count}
                </p>
              </div>
            </div>
          )}

          {/* 24h Reminder Scheduler controls (FR-14, AC-06) */}
          <div className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Plánovač automatických připomínek (24 h před termínem)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Automatická úloha kontroluje potvrzené rezervace 24 hodin před začátkem termínu.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleRunReminders(false)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Spustit kontrolu nyní
              </button>
              <button
                type="button"
                onClick={() => void handleRunReminders(true)}
                className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
              >
                Ověřit odeslání 24 h před zítřejším termínem
              </button>
            </div>
          </div>

          {schedulerFeedback && (
            <div role="status" className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
              {schedulerFeedback}
            </div>
          )}

          {/* NotificationLog Table */}
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Typ</th>
                    <th className="px-4 py-3">Kanál</th>
                    <th className="px-4 py-3">Příjemce</th>
                    <th className="px-4 py-3">Předmět a text zprávy</th>
                    <th className="px-4 py-3 text-right">Stav odeslání</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {notifications.map((n) => (
                    <tr key={n.notification_id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 text-xs font-semibold text-slate-800">{n.type}</td>
                      <td className="px-4 py-3 text-xs font-mono-tabular text-slate-600">{n.channel}</td>
                      <td className="px-4 py-3 text-xs font-mono-tabular text-slate-700">{n.recipient}</td>
                      <td className="px-4 py-3">
                        <p className="text-xs font-semibold text-slate-900">{n.subject}</p>
                        <p className="mt-0.5 text-xs text-slate-600">{n.message}</p>
                      </td>
                      <td className="px-4 py-3 text-right text-xs font-mono-tabular">
                        {n.sent_at ? (
                          <span className="text-emerald-700">
                            Odesláno {formatDateTimeCompact(n.sent_at)}
                          </span>
                        ) : (
                          <span className="text-slate-500">
                            Naplánováno na {formatDateTimeCompact(n.scheduled_for)}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </main>
  );
};
