import { z } from "zod";
import { BILLING_INTERVALS, PLAN_CODES, subscriptionView } from "./billing";
import { TENANT_STATUSES, type TenantStatus } from "./tenant";

/**
 * Cobro simulado (plan SaaS F4, §7). Tekzaya es un proyecto académico: ninguna
 * pasarela real, ningún dinero. La pasarela ficticia aprueba, rechaza, renueva y
 * falla según la tarjeta de prueba, y el formulario solo acepta estas tarjetas
 * para que nadie escriba datos reales.
 */

export const TEST_CARD_BEHAVIORS = ["success", "declined", "insufficient_funds", "renewal_fails"] as const;
export type TestCardBehavior = (typeof TEST_CARD_BEHAVIORS)[number];

export interface TestCard {
  number: string;
  brand: "visa" | "mastercard";
  behavior: TestCardBehavior;
  /** Lo que hace, para la lista de la página de pago. */
  label: string;
}

/** §7.3. Cualquier fecha futura y cualquier CVC de 3 dígitos sirven. */
export const TEST_CARDS: readonly TestCard[] = [
  { number: "4242424242424242", brand: "visa", behavior: "success", label: "Pago aprobado y renovaciones aprobadas" },
  { number: "4000000000000002", brand: "visa", behavior: "declined", label: "Pago rechazado: tarjeta rechazada" },
  { number: "4000000000009995", brand: "visa", behavior: "insufficient_funds", label: "Pago rechazado: fondos insuficientes" },
  { number: "4000000000000341", brand: "visa", behavior: "renewal_fails", label: "El primer pago se aprueba y la renovación falla" },
  { number: "5555555555554444", brand: "mastercard", behavior: "success", label: "Mastercard aprobada" },
];

export const CARD_BRAND_LABELS: Record<TestCard["brand"], string> = { visa: "Visa", mastercard: "Mastercard" };

export const digitsOnly = (value: string): string => value.replace(/\D/g, "");

/** `4242424242424242` → `4242 4242 4242 4242`. */
export function formatCardNumber(value: string): string {
  return digitsOnly(value)
    .slice(0, 16)
    .replace(/(\d{4})(?=\d)/g, "$1 ");
}

export function findTestCard(number: string): TestCard | null {
  const digits = digitsOnly(number);
  return TEST_CARDS.find((card) => card.number === digits) ?? null;
}

export const NOT_A_TEST_CARD = "Usa una tarjeta de prueba";

/** La tarjeta vence al terminar su mes. */
export function cardExpired(expMonth: number, expYear: number, now = new Date()): boolean {
  const year = expYear < 100 ? 2000 + expYear : expYear;
  return new Date(Date.UTC(year, expMonth, 1)) <= now;
}

export const cardInput = z
  .object({
    number: z.string().trim().min(1, "Escribe el número de la tarjeta"),
    expMonth: z.coerce.number().int().min(1, "Mes inválido").max(12, "Mes inválido"),
    expYear: z.coerce.number().int().min(0).max(2100),
    cvc: z.string().trim().regex(/^\d{3}$/, "El CVC tiene 3 dígitos"),
    name: z.string().trim().min(1, "Escribe el nombre que figura en la tarjeta").max(80),
  })
  .superRefine((card, ctx) => {
    if (!findTestCard(card.number)) ctx.addIssue({ code: "custom", path: ["number"], message: NOT_A_TEST_CARD });
    if (cardExpired(card.expMonth, card.expYear)) {
      ctx.addIssue({ code: "custom", path: ["expMonth"], message: "La tarjeta está vencida" });
    }
  });
export type CardInput = z.infer<typeof cardInput>;

/** Lo único que se guarda de una tarjeta: marca, últimos 4 y comportamiento. */
export const savedCard = z.object({
  brand: z.string(),
  last4: z.string(),
});
export type SavedCard = z.infer<typeof savedCard>;

// ── Elegir plan y pagar ───────────────────────────────────────

/** Sin `card`, se cobra a la tarjeta guardada. El precio es por plan: no se eligen técnicos. */
export const checkoutInput = z.object({
  planCode: z.enum(PLAN_CODES),
  interval: z.enum(BILLING_INTERVALS),
  card: cardInput.optional(),
});
export type CheckoutInput = z.infer<typeof checkoutInput>;

export const quoteInput = checkoutInput.omit({ card: true });
export type QuoteInput = z.infer<typeof quoteInput>;

export const payInvoiceInput = z.object({ card: cardInput.optional() });
export type PayInvoiceInput = z.infer<typeof payInvoiceInput>;

export const invoiceLine = z.object({
  description: z.string(),
  /** Centavos; los créditos van en negativo. */
  amount: z.number().int(),
});
export type InvoiceLine = z.infer<typeof invoiceLine>;

/** Lo que costaría un cambio, antes de pagar: el total ya lleva el prorrateo (§7.4). */
export const billingQuote = z.object({
  kind: z.enum(["new", "change"]),
  lines: z.array(invoiceLine),
  /** Lo que se cobra ahora. */
  total: z.number().int(),
  /** Saldo a favor que queda para la próxima renovación. */
  creditAfter: z.number().int(),
  periodStart: z.string(),
  periodEnd: z.string(),
  /** Seguirían sobrando cosas con el plan nuevo: hay 14 días para ajustarse. */
  downgradeGraceDays: z.number().int().nullable(),
});
export type BillingQuote = z.infer<typeof billingQuote>;

export const INVOICE_STATUSES = ["paid", "failed", "refunded"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  paid: "Pagada",
  failed: "Pago fallido",
  refunded: "Reembolsada",
};

export const invoiceView = z.object({
  number: z.string(),
  status: z.enum(INVOICE_STATUSES),
  issuedAt: z.string(),
  paidAt: z.string().nullable(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  lines: z.array(invoiceLine),
  total: z.number().int(),
  currency: z.literal("USD"),
  card: savedCard.nullable(),
  failureReason: z.string().nullable(),
});
export type InvoiceView = z.infer<typeof invoiceView>;

/** Resultado de un pago: la factura nueva y la pantalla vuelve a pedir la facturación. */
export const paymentResult = z.object({ invoice: invoiceView.nullable() });
export type PaymentResult = z.infer<typeof paymentResult>;

/** Código del rechazo de la pasarela: el formulario muestra el motivo y no cambia nada. */
export const PAYMENT_DECLINED = "payment_declined";

// ── Impagos y período de gracia (§7.6) ───────────────────────

/** Días 1 a 7 con todo; 8 a 14 en solo lectura; desde el 15, suspendida. */
export const PAST_DUE_GRACE_DAYS = 7;
export const PAST_DUE_SUSPEND_DAYS = 14;
/** Una empresa cancelada guarda sus datos 90 días, con avisos a los 60 y a los 85. */
export const CANCELED_RETENTION_DAYS = 90;
export const CANCELED_NOTICE_DAYS = [60, 85] as const;
/** Aviso de que la prueba termina pronto. */
export const TRIAL_ENDING_NOTICE_DAYS = 3;

export const DAY_MS = 86_400_000;

export const BILLING_PHASES = ["ok", "grace", "read_only", "suspended"] as const;
export type BillingPhase = (typeof BILLING_PHASES)[number];

/**
 * En qué tramo del impago está una empresa. La API lo usa para cortar las
 * escrituras y la web para los avisos; `now` es el reloj de facturación de la
 * empresa (que la demostración puede adelantar).
 */
export function billingPhase(status: TenantStatus | null | undefined, pastDueSince: Date | null | undefined, now: Date): BillingPhase {
  if (status === "suspended") return "suspended";
  if (status !== "past_due" || !pastDueSince) return "ok";
  const elapsed = now.getTime() - pastDueSince.getTime();
  if (elapsed < PAST_DUE_GRACE_DAYS * DAY_MS) return "grace";
  if (elapsed < PAST_DUE_SUSPEND_DAYS * DAY_MS) return "read_only";
  return "suspended";
}

/** El estado de facturación que viaja con `/me`: los avisos fijos de la app salen de aquí. */
export const billingState = z.object({
  tenantStatus: z.enum(TENANT_STATUSES),
  phase: z.enum(BILLING_PHASES),
  /** Reloj de facturación de la empresa (adelantado en la demostración). */
  now: z.string(),
  pastDueSince: z.string().nullable(),
  readOnlyAt: z.string().nullable(),
  suspendAt: z.string().nullable(),
  trialEndsAt: z.string().nullable(),
  /** Tras bajar de plan con cosas de sobra: hasta cuándo rigen los límites anteriores. */
  downgradeGraceUntil: z.string().nullable().optional(),
  /** Venció ese plazo y sigue por encima del plan: la cuenta está en solo lectura. */
  overLimitSince: z.string().nullable().optional(),
});
export type BillingState = z.infer<typeof billingState>;

/** Códigos de la API cuando el impago corta el uso. */
export const BILLING_READ_ONLY = "billing_read_only";
export const BILLING_SUSPENDED = "billing_suspended";
/** Venció el plazo tras bajar de plan y la empresa sigue usando más de lo que permite. */
export const PLAN_OVER_LIMIT = "plan_over_limit";

// ── Pantalla "Plan y facturación" con el cobro ───────────────

export const billingAccount = z.object({
  subscription: subscriptionView
    .extend({
      paymentMethod: savedCard.nullable(),
      creditCents: z.number().int(),
    })
    .nullable(),
  invoices: z.array(invoiceView),
  state: billingState,
  /** Hasta cuándo se mantienen los límites del plan anterior tras bajar (§4.4). */
  downgradeGraceUntil: z.string().nullable(),
  /** Controles de la demostración (§7.7) mientras la consola (F5) no existe. */
  demoControls: z.boolean(),
});
export type BillingAccount = z.infer<typeof billingAccount>;

export const advanceClockInput = z.object({ days: z.coerce.number().int().min(1).max(400) });
export type AdvanceClockInput = z.infer<typeof advanceClockInput>;
