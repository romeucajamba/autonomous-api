export const QUEUE_NAMES = {
  NOTIFICATIONS: 'notifications',
  PAYMENTS: 'payments',
  MATCHING: 'matching',
  PAYMENT_RECONCILIATION: 'payment-reconciliation',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export interface NotificationJobPayload {
  type:
    | 'sms'
    | 'sms_activation'
    | 'sms_password_reset'
    | 'sms_bulk'
    | 'email'
    | 'push'
    | 'booking_reminder';
  phone?: string;
  phones?: string[];
  email?: string;
  html?: string;
  code?: string;
  name?: string;
  subject?: string;
  message?: string;
  userId?: string;
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
  notificationType?: string;
  requestId?: string;
  deviceTokens?: string[];
}

export interface PaymentJobPayload {
  type:
    | 'payment_post_settlement'
    | 'payment_reference_expiry_check'
    | 'payment_receipt_email';
  paymentId: string;
  requestId?: string | null;
  transactionId?: string | null;
  amount?: number;
  creditedAmount?: number;
  clientEmail?: string | null;
  clientName?: string | null;
  providerEmail?: string | null;
  providerName?: string | null;
  serviceTitle?: string;
  referenceNumber?: string | null;
  invoiceNumber?: string | null;
}

export interface MatchingJobPayload {
  type: 'auto_match_dispatch' | 'urgent_broadcast' | 'matching_escalation';
  requestId: string;
  categoryId?: string | null;
  clientProfileId?: string;
  latitude?: number | null;
  longitude?: number | null;
  maxDistanceKm?: number;
  serviceArea?: string | null;
  attempt?: number;
}

export interface PaymentReconciliationJobPayload {
  triggeredBy?: string;
  lookbackHours?: number;
}

export interface QueueHealthSnapshot {
  name: QueueName;
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  delayed: number;
  paused: number;
  backlog: number;
  oldestWaitingAgeMs: number;
  delayedAlert: boolean;
}
