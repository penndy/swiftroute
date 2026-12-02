import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';

export type AppRoute = '/' | '/admin' | '/privacy' | '/terms' | '/about';

interface HeaderProps {
  currentRoute: AppRoute;
  onNavigate: (route: AppRoute, hash?: string) => void;
}

export const Header: React.FC<HeaderProps> = ({ currentRoute, onNavigate }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleLinkClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    route: AppRoute,
    hash?: string,
  ) => {
    e.preventDefault();
    setMobileMenuOpen(false);
    onNavigate(route, hash);
  };

  return (
    <header className="sticky top-0 z-40 pt-3 sm:pt-4 px-4 sm:px-6 lg:px-8 bg-white/80 backdrop-blur-xs">
      <div className="max-w-7xl mx-auto">
        <div className="h-16 flex items-center justify-between gap-8 rounded-full bg-white px-5 sm:px-6 shadow-sm ring-1 ring-slate-200/90">
          {/* Zone 1: Single text element brand wordmark */}
          <a
            href={import.meta.env.BASE_URL}
            onClick={(e) => handleLinkClick(e, '/')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 hover:text-emerald-700 transition-colors"
          >
            SwiftRoute Logistics
          </a>

          {/* Zone 2: 5 concise single-line text navigation links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href={import.meta.env.BASE_URL}
              onClick={(e) => handleLinkClick(e, '/')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-emerald-700 hover:underline underline-offset-4 ${
                currentRoute === '/' ? 'text-slate-900 font-semibold' : ''
              }`}
            >
              Track Parcel
            </a>
            <a
              href={`${import.meta.env.BASE_URL}#how-it-works`}
              onClick={(e) => handleLinkClick(e, '/', 'how-it-works')}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-emerald-700 hover:underline underline-offset-4"
            >
              How It Works
            </a>
            <a
              href={`${import.meta.env.BASE_URL}privacy`}
              onClick={(e) => handleLinkClick(e, '/privacy')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-emerald-700 hover:underline underline-offset-4 ${
                currentRoute === '/privacy' ? 'text-slate-900 font-semibold' : ''
              }`}
            >
              Privacy Policy
            </a>
            <a
              href={`${import.meta.env.BASE_URL}terms`}
              onClick={(e) => handleLinkClick(e, '/terms')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-emerald-700 hover:underline underline-offset-4 ${
                currentRoute === '/terms' ? 'text-slate-900 font-semibold' : ''
              }`}
            >
              Terms of Service
            </a>
            <a
              href={`${import.meta.env.BASE_URL}about`}
              onClick={(e) => handleLinkClick(e, '/about')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-emerald-700 hover:underline underline-offset-4 ${
                currentRoute === '/about' ? 'text-slate-900 font-semibold' : ''
              }`}
            >
              About Us
            </a>
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="flex items-center gap-3 shrink-0">
            <a
              href={`${import.meta.env.BASE_URL}admin`}
              onClick={(e) => handleLinkClick(e, '/admin')}
              className={`hidden sm:inline-flex items-center justify-center px-5 py-2.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 ${
                currentRoute === '/admin'
                  ? 'bg-sky-700 text-white hover:bg-sky-800'
                  : 'bg-[#00553F] text-white hover:bg-[#00382E]'
              }`}
            >
              Dispatch Portal
            </a>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="md:hidden inline-flex items-center justify-center w-10 h-10 rounded-full border border-slate-200 text-slate-700 hover:bg-sky-50"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="md:hidden mt-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 space-y-1 shadow-lg">
            <a
              href={import.meta.env.BASE_URL}
              onClick={(e) => handleLinkClick(e, '/')}
              className="block px-3 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-sky-50"
            >
              Track Parcel
            </a>
            <a
              href={`${import.meta.env.BASE_URL}#how-it-works`}
              onClick={(e) => handleLinkClick(e, '/', 'how-it-works')}
              className="block px-3 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-sky-50"
            >
              How It Works
            </a>
            <a
              href={`${import.meta.env.BASE_URL}privacy`}
              onClick={(e) => handleLinkClick(e, '/privacy')}
              className="block px-3 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-sky-50"
            >
              Privacy Policy
            </a>
            <a
              href={`${import.meta.env.BASE_URL}terms`}
              onClick={(e) => handleLinkClick(e, '/terms')}
              className="block px-3 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-sky-50"
            >
              Terms of Service
            </a>
            <a
              href={`${import.meta.env.BASE_URL}about`}
              onClick={(e) => handleLinkClick(e, '/about')}
              className="block px-3 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-sky-50"
            >
              About Us
            </a>
            <a
              href={`${import.meta.env.BASE_URL}admin`}
              onClick={(e) => handleLinkClick(e, '/admin')}
              className="block px-3 py-2 text-sm font-semibold text-emerald-800 rounded-lg hover:bg-emerald-50"
            >
              Dispatch Portal
            </a>
          </div>
        )}
      </div>
    </header>
  );
};
