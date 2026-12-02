import {
  billingAccount,
  billingOverview,
  billingQuote,
  paymentResult,
  type AdvanceClockInput,
  type AutoRenewInput,
  type BillingAccount,
  type BillingOverview,
  type BillingQuote,
  type CheckoutInput,
  type PayInvoiceInput,
  type PaymentResult,
  type QuoteInput,
  type RenewInput,
} from "@tekzaya/shared";
import { z } from "zod";
import { apiFetch } from "./client";

export const billingKeys = {
  overview: ["billing", "overview"] as const,
  account: ["billing", "account"] as const,
  quote: (input: QuoteInput) => ["billing", "quote", input] as const,
};

export function getBilling(): Promise<BillingOverview> {
  return apiFetch("/billing", billingOverview);
}

// ── Cobro simulado (plan SaaS F4) ─────────────────────────────

export function getBillingAccount(): Promise<BillingAccount> {
  return apiFetch("/billing/account", billingAccount);
}

export function getQuote(input: QuoteInput): Promise<BillingQuote> {
  return apiFetch("/billing/quote", billingQuote, { method: "POST", body: JSON.stringify(input) });
}

export function checkout(input: CheckoutInput): Promise<PaymentResult> {
  return apiFetch("/billing/checkout", paymentResult, { method: "POST", body: JSON.stringify(input) });
}

export function payInvoice(number: string, input: PayInvoiceInput): Promise<PaymentResult> {
  return apiFetch(`/billing/invoices/${encodeURIComponent(number)}/pay`, paymentResult, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Pagar el próximo período antes de que venza (desde 5 días antes). */
export function renewEarly(input: RenewInput): Promise<PaymentResult> {
  return apiFetch("/billing/renew", paymentResult, { method: "POST", body: JSON.stringify(input) });
}

export function setAutoRenew(input: AutoRenewInput): Promise<BillingAccount> {
  return apiFetch("/billing/auto-renew", billingAccount, { method: "PUT", body: JSON.stringify(input) });
}

export function cancelSubscription(): Promise<BillingAccount> {
  return apiFetch("/billing/cancel", billingAccount, { method: "POST" });
}

export function resumeSubscription(): Promise<BillingAccount> {
  return apiFetch("/billing/resume", billingAccount, { method: "POST" });
}

/** El PDF lo sirve la API con la sesión: basta un enlace. */
export function invoicePdfUrl(number: string): string {
  return `/api/v1/billing/invoices/${encodeURIComponent(number)}/pdf`;
}

// ── Controles de la demostración (§7.7) ──────────────────────

const demoResult = z.object({ result: z.string(), account: billingAccount });

export type DemoResult = z.infer<typeof demoResult>;

const demo = (path: string, init: RequestInit = { method: "POST" }) => apiFetch(`/billing/demo/${path}`, demoResult, init);

export const demoControls = {
  advanceClock: (input: AdvanceClockInput) => demo("advance-clock", { method: "POST", body: JSON.stringify(input) }),
  nextRenewal: () => demo("next-renewal"),
  endTrial: () => demo("end-trial"),
  failNextRenewal: () => demo("fail-next-renewal"),
  markPaid: (number: string) => demo(`invoices/${encodeURIComponent(number)}/mark-paid`),
};
