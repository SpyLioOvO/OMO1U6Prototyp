import { useState } from 'react';
import { TopBar, type AppView } from './components/TopBar';
import { PatientBookingPortal } from './components/PatientBookingPortal';
import { NursePortal } from './components/NursePortal';

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('patient');
  const [nurseToken, setNurseToken] = useState<string | null>(null);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <TopBar
        activeView={activeView}
        onNavigate={setActiveView}
        isNurseAuthenticated={Boolean(nurseToken)}
        onNurseLogout={() => setNurseToken(null)}
      />

      <section
        aria-label="Informace o semestrálním projektu"
        className="border-b border-slate-200 bg-slate-100/80"
      >
        <div className="mx-auto max-w-[1280px] px-4 py-3.5 sm:px-6">
          <p className="font-[family-name:var(--font-display)] text-base font-bold tracking-tight text-slate-900 sm:text-xl [text-wrap:balance]">
            OMO1 Semestrální projekt, tvůrci: Jan Bělka, Leonard Špaček
          </p>
          <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
            Tento rezervační systém není reálný, jedná se o semestrální projekt k předmětu OMO1
          </p>
        </div>
      </section>

      <div className="flex-1">
        {activeView === 'patient' ? (
          <PatientBookingPortal />
        ) : (
          <NursePortal
            token={nurseToken}
            onAuthenticated={(token) => setNurseToken(token)}
          />
        )}
      </div>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-6 py-4 text-xs text-slate-500">
          <span>Ordinace MedPoint · Letenské náměstí 14, Praha 7</span>
          <span>Ochrana osobních údajů (GDPR) · Šifrovaná kartotéka pacientů</span>
        </div>
      </footer>
    </div>
  );
}
