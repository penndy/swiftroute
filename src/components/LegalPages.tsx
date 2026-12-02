import React from 'react';
import { ArrowLeft, Building2, FileText, Lock, ShieldCheck, X } from 'lucide-react';
import type { AppRoute } from './Header';

export type LegalTopic = 'privacy' | 'terms' | 'about';

interface LegalContentProps {
  topic: LegalTopic;
}

const LEGAL_COPY: Record<
  LegalTopic,
  {
    title: string;
    subtitle: string;
    updated: string;
    sections: Array<{ heading: string; body: string }>;
  }
> = {
  privacy: {
    title: 'Privacy Policy',
    subtitle:
      'How SwiftRoute Logistics collects, partitions, encrypts, and restricts parcel data strictly to order fulfillment.',
    updated: 'Effective November 2026',
    sections: [
      {
        heading: '1. Purpose-Limited Fulfillment Collection',
        body: 'SwiftRoute Logistics collects sender and recipient routing details solely to sort, transport, clear, and deliver commercial parcels assigned a SwiftRoute 12-character tracking identifier. We never sell, rent, or broker shipment or contact records for marketing or third-party analytics.',
      },
      {
        heading: '2. Strict Public vs. Private Data Partitioning',
        body: 'Our database separates public transit milestones from personally identifiable information (PII). The public tracking view retrieves only the current milestone status, origin city, destination city, regional sortation hub, and estimated delivery date. Customer full names, street-level delivery addresses, phone numbers, emails, and internal dock instructions are stored in an isolated subcollection restricted strictly to authenticated SwiftRoute dispatch personnel.',
      },
      {
        heading: '3. Encryption & Access Controls',
        body: 'All network traffic between your browser and Cloud Firestore is encrypted using TLS. Stored parcel manifests and recipient subcollections are encrypted at rest by Google Cloud infrastructure and protected by zero-trust Firestore security rules requiring verified staff authentication for administrative reads and writes.',
      },
      {
        heading: '4. Tracking ID Confidentiality & Retention',
        body: 'SwiftRoute generates cryptographically random 12-character alphanumeric tracking identifiers so parcel statuses cannot be enumerated sequentially. Customers seeking record deletion or fulfillment privacy inquiries may contact support@swiftroutelogistics.example during business hours.',
      },
    ],
  },
  terms: {
    title: 'Terms of Service',
    subtitle:
      'Commercial carriage terms, tracking portal access rules, and dispatch portal responsibilities.',
    updated: 'Effective November 2026',
    sections: [
      {
        heading: '1. Authorized Use of Public Milestone Tracking',
        body: 'The public SwiftRoute Logistics tracking portal is provided solely for senders and authorized recipients to check parcel progress using a valid 12-character SwiftRoute tracking identifier. Automated scraping, brute-force enumeration, or unauthorized probing of tracking identifiers is strictly prohibited.',
      },
      {
        heading: '2. Commercial Parcel Acceptance & Routing',
        body: 'Estimated delivery dates reflect operational hub transit projections across SwiftRoute Priority Ground, SwiftRoute Express Air, and SwiftRoute Commercial Freight tiers. Regional weather, facility inspection, or recipient dock scheduling may adjust hub departure windows.',
      },
      {
        heading: '3. Authenticated Dispatch Portal Governance',
        body: 'Access to the /admin dispatch console is restricted to verified SwiftRoute Logistics personnel authenticated via Firebase Authentication. Staff members are accountable for accurate hub checkpoint entries and safeguarding recipient street-level delivery instructions.',
      },
      {
        heading: '4. Support & Claims',
        body: 'Shipment exceptions, address corrections, and fulfillment inquiries must be submitted to support@swiftroutelogistics.example with the 12-character tracking identifier during operating hours (Mon–Fri 07:00–20:00 EST, Sat 08:00–16:00 EST).',
      },
    ],
  },
  about: {
    title: 'About SwiftRoute Logistics',
    subtitle:
      'Dedicated commercial parcel carriage built on transparent hub milestones and privacy-first customer lookup.',
    updated: 'SwiftRoute Logistics Network',
    sections: [
      {
        heading: '1. End-to-End Commercial Parcel Operations',
        body: 'SwiftRoute Logistics operates dedicated regional consolidation and linehaul hubs for commercial shippers and enterprise fulfillment teams. Every parcel moves exclusively through SwiftRoute-managed dispatch facilities from manifest creation to final delivery.',
      },
      {
        heading: '2. Real-Time Milestone Synchronization',
        body: 'When a SwiftRoute hub operator scans a parcel or updates its route status in our authenticated dispatch console, the milestone update synchronizes immediately via Cloud Firestore real-time listeners to any open customer tracking view without requiring page reloads.',
      },
      {
        heading: '3. Privacy-By-Architecture Delivery Tracking',
        body: 'We believe checking a delivery timeline should never expose a recipient’s home or office street address, phone number, or full name on the open web. Every SwiftRoute tracking view displays only city and hub checkpoints while preserving complete delivery instructions exclusively for our verified dispatch staff.',
      },
      {
        heading: '4. Contact SwiftRoute Support',
        body: 'Reach our operations desk at support@swiftroutelogistics.example. Business Hours: Monday through Friday 07:00–20:00 EST, and Saturday 08:00–16:00 EST.',
      },
    ],
  },
};

export const LegalBody: React.FC<LegalContentProps> = ({ topic }) => {
  const data = LEGAL_COPY[topic];
  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-slate-200">
        <p className="text-xs font-medium text-emerald-700">{data.updated}</p>
        <h1 className="mt-1.5 font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          {data.title}
        </h1>
        <p className="mt-2 text-sm sm:text-base text-slate-600 leading-relaxed">
          {data.subtitle}
        </p>
      </div>

      <div className="space-y-6">
        {data.sections.map((section) => (
          <section key={section.heading} className="space-y-1.5">
            <h2 className="font-display text-base font-semibold text-slate-900">
              {section.heading}
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">{section.body}</p>
          </section>
        ))}
      </div>
    </div>
  );
};

interface LegalPageViewProps {
  topic: LegalTopic;
  onNavigate: (route: AppRoute) => void;
}

export const LegalPageView: React.FC<LegalPageViewProps> = ({ topic, onNavigate }) => {
  return (
    <main className="flex-1 bg-white">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Parcel Tracking
          </button>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => onNavigate('/privacy')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                topic === 'privacy'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/terms')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                topic === 'terms'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Terms of Service
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/about')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                topic === 'about'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              About Us
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-10">
          <LegalBody topic={topic} />
        </div>
      </div>
    </main>
  );
};

interface LegalModalProps {
  topic: LegalTopic | null;
  onClose: () => void;
  onOpenFullPage: (route: AppRoute) => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({
  topic,
  onClose,
  onOpenFullPage,
}) => {
  React.useEffect(() => {
    if (!topic) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [topic, onClose]);

  if (!topic) return null;

  const Icon = topic === 'privacy' ? Lock : topic === 'terms' ? FileText : Building2;
  const route: AppRoute =
    topic === 'privacy' ? '/privacy' : topic === 'terms' ? '/terms' : '/about';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={LEGAL_COPY[topic].title}
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-xl">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Icon className="w-4 h-4 text-emerald-700" />
            <span>SwiftRoute Logistics · {LEGAL_COPY[topic].title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto">
          <LegalBody topic={topic} />
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 rounded-b-xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <span>support@swiftroutelogistics.example</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFullPage(route);
              }}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
            >
              Open Dedicated Page
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
