// The shape of all the business data, as the frontend store keeps it (ss-frontend/src/store/db.ts).
// Written by hand; the other files in this folder are copied from the frontend.
import type {
  AmcContract, Area, Coupon, EstimatorConfig, Faq, Invoice, Job, Lead, MediaItem, Notice, Package, PriceItem, Project, Promotion, Quote, Referral,
  Settings, SiteContent, TestReport, Testimonial, Ticket,
} from './types';

export type CounterKey = 'lead' | 'quote' | 'job' | 'amc' | 'ticket' | 'invoice' | 'report';

export interface DBData {
  settings: Settings;
  priceItems: PriceItem[];
  estimator: EstimatorConfig;
  areas: Area[];
  coupons: Coupon[];
  packages: Package[];
  projects: Project[];
  testimonials: Testimonial[];
  faqs: Faq[];
  leads: Lead[];
  quotes: Quote[];
  jobs: Job[];
  amc: AmcContract[];
  tickets: Ticket[];
  invoices: Invoice[];
  notices: Notice[];
  testReports: TestReport[];
  referrals: Referral[];
  counters: Record<CounterKey, number>;
  site: SiteContent;
  promotions: Promotion[];
  media: MediaItem[];
}
