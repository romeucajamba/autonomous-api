export const QUEUE_NAMES = {
  NOTIFICATIONS: 'notifications',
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

export interface PaymentReconciliationJobPayload {
  triggeredBy?: string;
  lookbackHours?: number;
}
