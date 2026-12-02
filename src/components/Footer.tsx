import React from 'react';
import { Clock, Mail, ShieldCheck } from 'lucide-react';
import type { AppRoute } from './Header';

interface FooterProps {
  onNavigate: (route: AppRoute, hash?: string) => void;
  onOpenLegalModal: (topic: 'privacy' | 'terms' | 'about') => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate, onOpenLegalModal }) => {
  const handleNav = (
    e: React.MouseEvent<HTMLAnchorElement>,
    route: AppRoute,
    hash?: string,
  ) => {
    e.preventDefault();
    onNavigate(route, hash);
  };

  return (
    <footer className="border-t border-slate-200 bg-slate-50/70 text-slate-600">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 pb-10 border-b border-slate-200">
          <div className="md:col-span-5 space-y-3">
            <p className="font-display text-base font-bold text-slate-900">
              SwiftRoute Logistics
            </p>
            <p className="text-sm text-slate-600 leading-relaxed max-w-md">
              Commercial parcel logistics and hub milestone visibility. Every public
              tracking lookup exposes non-sensitive routing checkpoints only, keeping
              customer identities and delivery street addresses encrypted in restricted
              dispatch storage.
            </p>
            <div className="flex items-center gap-2 text-xs text-slate-500 pt-1">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Encrypted TLS Transit &amp; Partitioned Recipient Storage</span>
            </div>
          </div>

          <div className="md:col-span-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Customer Support &amp; Dispatch Hours
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2 text-slate-600">
                <Mail className="w-4 h-4 text-slate-400 shrink-0" />
                <a
                  href="mailto:support@swiftroutelogistics.example"
                  className="hover:text-slate-900 underline underline-offset-4"
                >
                  support@swiftroutelogistics.example
                </a>
              </div>
              <div className="flex items-start gap-2 text-slate-600">
                <Clock className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <div>
                  <p>Mon – Fri: 07:00 – 20:00 EST</p>
                  <p className="text-slate-500 text-xs mt-0.5">
                    Saturday: 08:00 – 16:00 EST · Sunday: Automated Hub Ops
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="md:col-span-3 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              Trust, Compliance &amp; Pages
            </h3>
            <ul className="space-y-2 text-sm">
              <li>
                <a
                  href={`${import.meta.env.BASE_URL}privacy`}
                  onClick={(e) => handleNav(e, '/privacy')}
                  className="hover:text-slate-900 hover:underline underline-offset-4"
                >
                  Privacy Policy
                </a>
                <span className="mx-2 text-slate-300" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onOpenLegalModal('privacy')}
                  className="text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
                >
                  Quick View
                </button>
              </li>
              <li>
                <a
                  href={`${import.meta.env.BASE_URL}terms`}
                  onClick={(e) => handleNav(e, '/terms')}
                  className="hover:text-slate-900 hover:underline underline-offset-4"
                >
                  Terms of Service
                </a>
                <span className="mx-2 text-slate-300" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onOpenLegalModal('terms')}
                  className="text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
                >
                  Quick View
                </button>
              </li>
              <li>
                <a
                  href={`${import.meta.env.BASE_URL}about`}
                  onClick={(e) => handleNav(e, '/about')}
                  className="hover:text-slate-900 hover:underline underline-offset-4"
                >
                  About Us
                </a>
                <span className="mx-2 text-slate-300" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => onOpenLegalModal('about')}
                  className="text-xs font-medium text-emerald-700 hover:text-emerald-800 hover:underline"
                >
                  Quick View
                </button>
              </li>
              <li>
                <a
                  href={`${import.meta.env.BASE_URL}admin`}
                  onClick={(e) => handleNav(e, '/admin')}
                  className="hover:text-slate-900 hover:underline underline-offset-4"
                >
                  Dispatch Staff Portal
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="pt-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-slate-500">
          <p>
            © {new Date().getFullYear()} SwiftRoute Logistics. All commercial parcel
            operations and milestone telemetry managed directly by SwiftRoute Logistics.
          </p>
          <p>Support: support@swiftroutelogistics.example</p>
        </div>
      </div>
    </footer>
  );
};
