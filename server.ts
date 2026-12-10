import 'dotenv/config';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { createDatabase, seedDatabase } from './server/db.ts';
import {
  hashPassword,
  issueNurseToken,
  verifyNurseToken,
  verifyPassword,
  verifyPlainPasscodeTimingSafe,
} from './server/crypto.ts';
import {
  approveBookingRequest,
  createPatientRecord,
  getAlternativeSlots,
  getBookingRequestById,
  getMetricsSummary,
  listBookingRequests,
  listNotifications,
  listSlots,
  rejectBookingRequest,
  runReminderScheduler,
  searchPatients,
  submitBooking,
} from './server/bookingService.ts';
import { validateBookingPayload } from './src/lib/validation.ts';
import type { AppointmentSlot, EnrichedBookingRequest } from './src/types/domain.ts';

interface AuthenticatedWebSocket extends WebSocket {
  isAuthenticatedNurse?: boolean;
}

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const db = createDatabase();
  seedDatabase(db);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    const pathname = (request.url ?? '').split('?')[0];
    if (pathname === '/ws/nurse') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (rawWs) => {
    const ws = rawWs as AuthenticatedWebSocket;
    ws.isAuthenticatedNurse = false;

    const authTimeout = setTimeout(() => {
      if (!ws.isAuthenticatedNurse && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication required');
      }
    }, 5000);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; token?: string };
        if (msg.type === 'auth' && typeof msg.token === 'string') {
          const verified = verifyNurseToken(msg.token);
          if (verified) {
            ws.isAuthenticatedNurse = true;
            clearTimeout(authTimeout);
            ws.send(JSON.stringify({ type: 'connected', role: 'NURSE' }));
          } else {
            ws.close(4003, 'Invalid token');
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
    });
  });

  function broadcastToNurses(event: string, payload: unknown) {
    const message = JSON.stringify({ type: event, payload });
    for (const client of wss.clients) {
      const authed = client as AuthenticatedWebSocket;
      if (authed.isAuthenticatedNurse && authed.readyState === WebSocket.OPEN) {
        authed.send(message);
      }
    }
  }

  function hasEnvPasscode(): boolean {
    return Boolean(process.env.NURSE_PASSCODE && process.env.NURSE_PASSCODE.trim().length > 0);
  }

  function getStoredCredential(): { password_hash: string } | undefined {
    return db
      .prepare('SELECT password_hash FROM nurse_credentials WHERE id = 1')
      .get() as { password_hash: string } | undefined;
  }

  function requireNurseAuth(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Přístup do rozhraní sestry vyžaduje přihlášení.' });
      return;
    }
    const token = authHeader.slice(7).trim();
    const payload = verifyNurseToken(token);
    if (!payload) {
      res.status(401).json({ error: 'Platnost relace vypršela. Přihlaste se prosím znovu.' });
      return;
    }
    next();
  }

  // --- Auth Routes ---
  app.get('/api/v1/auth/status', (_req, res) => {
    const envConfigured = hasEnvPasscode();
    const stored = getStoredCredential();
    res.json({
      envConfigured,
      needsSetup: !envConfigured && !stored,
    });
  });

  app.post('/api/v1/auth/setup', (req, res) => {
    if (hasEnvPasscode() || getStoredCredential()) {
      res.status(409).json({ error: 'Heslo sestry je již nakonfigurováno.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.trim().length < 6) {
      res.status(422).json({ error: 'Heslo musí mít alespoň 6 znaků.' });
      return;
    }
    const hash = hashPassword(password);
    try {
      db.prepare('INSERT INTO nurse_credentials (id, password_hash, updated_at) VALUES (1, ?, ?)').run(
        hash,
        new Date().toISOString(),
      );
    } catch {
      res.status(409).json({ error: 'Heslo sestry již bylo nastaveno.' });
      return;
    }
    const token = issueNurseToken();
    res.status(201).json({ token, role: 'NURSE' });
  });

  app.post('/api/v1/auth/login', (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      res.status(400).json({ error: 'Zadejte heslo.' });
      return;
    }

    const envPass = process.env.NURSE_PASSCODE?.trim();
    if (envPass) {
      if (!verifyPlainPasscodeTimingSafe(password, envPass)) {
        res.status(401).json({ error: 'Neplatné heslo sestry.' });
        return;
      }
      res.json({ token: issueNurseToken(), role: 'NURSE' });
      return;
    }

    const stored = getStoredCredential();
    if (!stored) {
      res.status(409).json({ error: 'Heslo sestry ještě nebylo nastaveno.' });
      return;
    }
    if (!verifyPassword(password, stored.password_hash)) {
      res.status(401).json({ error: 'Neplatné heslo sestry.' });
      return;
    }
    res.json({ token: issueNurseToken(), role: 'NURSE' });
  });

  // --- Public Slots & Booking Routes ---
  app.get('/api/v1/slots', (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
    const allowedStatus =
      statusParam === 'FREE' || statusParam === 'BOOKED' || statusParam === 'LOCKED'
        ? statusParam
        : undefined;
    const days = Number(req.query.days) > 0 ? Math.min(90, Number(req.query.days)) : 30;
    const slots = listSlots(db, { status: allowedStatus, days });
    res.json({ slots });
  });

  app.get('/api/v1/slots/alternatives', (req, res) => {
    const excludeSlotId = typeof req.query.excludeSlotId === 'string' ? req.query.excludeSlotId : '';
    const preferredTime =
      typeof req.query.preferredTime === 'string' ? req.query.preferredTime : undefined;
    const alternatives = getAlternativeSlots(db, excludeSlotId, preferredTime, 6);
    res.json({ alternatives });
  });

  app.post('/api/v1/bookings', (req, res) => {
    const outcome = submitBooking(db, req.body ?? {}, {
      onNurseAlert: (booking: EnrichedBookingRequest) => {
        broadcastToNurses('nurse:alert', booking);
      },
      onSlotChanged: (slot: AppointmentSlot) => {
        broadcastToNurses('slot:updated', slot);
      },
    });

    if (!outcome.ok) {
      if (outcome.code === 'VALIDATION_ERROR') {
        res.status(422).json({
          isValid: false,
          code: outcome.code,
          errors: outcome.errors,
        });
        return;
      }
      res.status(409).json({
        isValid: true,
        code: outcome.code,
        message: outcome.message,
        alternatives: outcome.alternatives,
      });
      return;
    }

    res.status(201).json({
      isValid: true,
      booking: outcome.booking,
      notifications: outcome.notifications,
    });
  });

  app.get('/api/v1/bookings/:requestId/status', (req, res) => {
    const booking = getBookingRequestById(db, req.params.requestId);
    if (!booking) {
      res.status(404).json({ error: 'Žádost nebyla nalezena.' });
      return;
    }
    // Expose only non-PII status metadata for patient tracking
    res.json({
      request_id: booking.request_id,
      status: booking.status,
      exception_reason: booking.exception_reason,
      rejection_reason: booking.rejection_reason,
      slot: booking.slot,
      resolved_at: booking.resolved_at,
    });
  });

  // --- Protected Nurse Portal & Clinical Service Task Routes ---
  app.get('/api/v1/nurse/requests', requireNurseAuth, (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status : undefined;
    const validStatuses = new Set(['NEW', 'VALIDATION_ERROR', 'PENDING_NURSE', 'APPROVED', 'REJECTED']);
    const filter = statusParam && validStatuses.has(statusParam)
      ? (statusParam as EnrichedBookingRequest['status'])
      : undefined;
    const requests = listBookingRequests(db, filter);
    res.json({ requests });
  });

  app.post('/api/v1/nurse/requests/:requestId/approve', requireNurseAuth, (req, res) => {
    const overrideSlotId =
      typeof req.body?.override_slot_id === 'string' && req.body.override_slot_id.trim()
        ? req.body.override_slot_id.trim()
        : undefined;

    const outcome = approveBookingRequest(db, req.params.requestId, {
      overrideSlotId,
      onUpdate: (booking) => broadcastToNurses('booking:updated', booking),
      onSlotChanged: (slot) => broadcastToNurses('slot:updated', slot),
    });

    if (!outcome.ok) {
      res.status(outcome.httpStatus).json({
        error: outcome.message,
        alternatives: outcome.alternatives ?? [],
      });
      return;
    }

    res.json({
      booking: outcome.booking,
      notifications: outcome.notifications,
    });
  });

  app.post('/api/v1/nurse/requests/:requestId/reject', requireNurseAuth, (req, res) => {
    const reason = typeof req.body?.rejection_reason === 'string' ? req.body.rejection_reason : '';
    const outcome = rejectBookingRequest(db, req.params.requestId, reason, {
      onUpdate: (booking) => broadcastToNurses('booking:updated', booking),
    });

    if (!outcome.ok) {
      res.status(outcome.httpStatus).json({ error: outcome.message });
      return;
    }

    res.json({
      booking: outcome.booking,
      notifications: outcome.notifications,
    });
  });

  app.get('/api/v1/patients/search', requireNurseAuth, (req, res) => {
    const birthNumber =
      typeof req.query.birth_number === 'string' ? req.query.birth_number : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const patients = searchPatients(db, { birth_number: birthNumber, q });
    res.json({ found: patients.length > 0, patients });
  });

  app.post('/api/v1/patients', requireNurseAuth, (req, res) => {
    const validation = validateBookingPayload({
      ...(req.body ?? {}),
      visit_reason: 'prevence',
      requested_slot_id: 'manual',
    });
    if (!validation.isValid || !validation.sanitized) {
      res.status(422).json({ errors: validation.errors });
      return;
    }
    const { found, patient } = createPatientRecord(db, validation.sanitized);
    res.status(found ? 200 : 201).json({
      found,
      patient_id: patient.patient_id,
      is_new_patient: patient.is_new_patient === 1,
    });
  });

  app.post('/api/v1/slots', requireNurseAuth, (req, res) => {
    const startIso = typeof req.body?.start_time === 'string' ? req.body.start_time : '';
    const durationMin = Number(req.body?.duration_minutes) || 30;
    const parsed = new Date(startIso);
    if (!startIso || Number.isNaN(parsed.getTime())) {
      res.status(422).json({ error: 'Zadejte platný datum a čas začátku termínu.' });
      return;
    }
    const end = new Date(parsed.getTime() + durationMin * 60000);
    const slotId = `slot-${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(
      "INSERT INTO appointment_slots (slot_id, start_time, end_time, status, request_id, reminder_sent) VALUES (?, ?, ?, 'FREE', NULL, 0)",
    ).run(slotId, parsed.toISOString(), end.toISOString());

    const created: AppointmentSlot = {
      slot_id: slotId,
      start_time: parsed.toISOString(),
      end_time: end.toISOString(),
      status: 'FREE',
      request_id: null,
      reminder_sent: false,
    };
    broadcastToNurses('slot:updated', created);
    res.status(201).json({ slot: created });
  });

  app.patch('/api/v1/slots/:slotId/book', requireNurseAuth, (req, res) => {
    const requestId = typeof req.body?.request_id === 'string' ? req.body.request_id.trim() : '';
    if (!requestId) {
      res.status(422).json({ error: 'Chybí request_id.' });
      return;
    }
    const outcome = approveBookingRequest(db, requestId, {
      overrideSlotId: req.params.slotId,
      onUpdate: (booking) => broadcastToNurses('booking:updated', booking),
      onSlotChanged: (slot) => broadcastToNurses('slot:updated', slot),
    });
    if (!outcome.ok) {
      res.status(outcome.httpStatus).json({ error: outcome.message, alternatives: outcome.alternatives ?? [] });
      return;
    }
    res.json({ booking: outcome.booking });
  });

  app.get('/api/v1/notifications', requireNurseAuth, (_req, res) => {
    res.json({ notifications: listNotifications(db) });
  });

  app.post('/api/v1/scheduler/run-reminders', requireNurseAuth, (req, res) => {
    const simTimeRaw = typeof req.body?.simulated_time === 'string' ? req.body.simulated_time : '';
    const refTime = simTimeRaw ? new Date(simTimeRaw) : new Date();
    if (Number.isNaN(refTime.getTime())) {
      res.status(422).json({ error: 'Neplatný simulovaný čas.' });
      return;
    }
    const sent = runReminderScheduler(db, refTime);
    res.json({
      checkedAt: refTime.toISOString(),
      sentCount: sent.length,
      sent,
    });
  });

  app.get('/api/v1/metrics', requireNurseAuth, (_req, res) => {
    res.json({ metrics: getMetricsSummary(db) });
  });

  // Periodic background 24h reminder check
  const reminderInterval = setInterval(() => {
    try {
      runReminderScheduler(db);
    } catch (err) {
      console.error('Reminder scheduler error:', err);
    }
  }, 30_000);
  reminderInterval.unref();

  app.get('/health', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Ordinace MedPoint server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
