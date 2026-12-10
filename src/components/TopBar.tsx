import React from 'react';

export type AppView = 'patient' | 'nurse';

interface TopBarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  isNurseAuthenticated: boolean;
  onNurseLogout: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  onNavigate,
  isNurseAuthenticated,
  onNurseLogout,
}) => {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-3 px-4 py-3.5 sm:gap-8 sm:px-6">
        {/* Zone 1: Single wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('patient')}
          className="text-left text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 sm:text-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-700"
        >
          Ordinace MedPoint
        </button>

        {/* Zone 2: Clean single-line nav links */}
        <nav aria-label="Hlavní navigace" className="flex items-center gap-3.5 text-xs font-medium sm:gap-6 sm:text-sm">
          <button
            type="button"
            onClick={() => onNavigate('patient')}
            className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-700 ${
              activeView === 'patient'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Rezervace termínu
          </button>
          <button
            type="button"
            onClick={() => onNavigate('nurse')}
            className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-700 ${
              activeView === 'nurse'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Rozhraní sestry
          </button>
        </nav>

        {/* Zone 3: Single primary action (desktop) */}
        <div className="hidden items-center shrink-0 md:flex">
          {activeView === 'nurse' && isNurseAuthenticated ? (
            <button
              type="button"
              onClick={onNurseLogout}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              Odhlásit se
            </button>
          ) : activeView === 'patient' ? (
            <button
              type="button"
              onClick={() => onNavigate('nurse')}
              className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              Vstup pro sestru
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('patient')}
              className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            >
              Objednat termín
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
