import { z } from "zod";
import { BILLING_INTERVALS, PLAN_CODES, subscriptionView } from "./billing";
import { TENANT_STATUSES, type TenantStatus } from "./tenant";

/**
 * Cobro simulado (plan SaaS F4, §7). Tekzaya es un proyecto académico: ninguna
 * pasarela real, ningún dinero. La pasarela ficticia aprueba, rechaza, renueva y
 * falla según la tarjeta de prueba. Cualquier otro número válido (Luhn) se
 * acepta y se aprueba siempre: nunca se cobra de verdad, y de la tarjeta solo
 * se guardan la marca y los últimos 4 dígitos.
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

export const CARD_BRANDS = ["visa", "mastercard", "amex", "discover", "other"] as const;
export type CardBrand = (typeof CARD_BRANDS)[number];

export const CARD_BRAND_LABELS: Record<CardBrand, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  other: "Tarjeta",
};

export const digitsOnly = (value: string): string => value.replace(/\D/g, "");

/** La marca por el prefijo del número. */
export function detectCardBrand(number: string): CardBrand {
  const digits = digitsOnly(number);
  if (/^4/.test(digits)) return "visa";
  if (/^(5[1-5]|2(2[2-9]|[3-6]\d|7[01]|720))/.test(digits)) return "mastercard";
  if (/^3[47]/.test(digits)) return "amex";
  if (/^(6011|65|64[4-9])/.test(digits)) return "discover";
  return "other";
}

/** American Express agrupa 4-6-5 y lleva CVC de 4 dígitos; las demás, de 4 en 4 y 3. */
export function cvcLengthOf(number: string): 3 | 4 {
  return detectCardBrand(number) === "amex" ? 4 : 3;
}

/** `4242424242424242` → `4242 4242 4242 4242`; una Amex, `3782 822463 10005`. */
export function formatCardNumber(value: string): string {
  const digits = digitsOnly(value).slice(0, 19);
  if (detectCardBrand(digits) === "amex") {
    return [digits.slice(0, 4), digits.slice(4, 10), digits.slice(10, 15)].filter(Boolean).join(" ");
  }
  return digits.replace(/(\d{4})(?=\d)/g, "$1 ");
}

/** Dígito de control de las tarjetas (algoritmo de Luhn). */
export function luhnValid(number: string): boolean {
  const digits = digitsOnly(number);
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function findTestCard(number: string): TestCard | null {
  const digits = digitsOnly(number);
  return TEST_CARDS.find((card) => card.number === digits) ?? null;
}

/** Lo que hará la pasarela simulada: el de la tarjeta de prueba, o aprobar. */
export function cardBehaviorOf(number: string): TestCardBehavior {
  return findTestCard(number)?.behavior ?? "success";
}

export const INVALID_CARD = "El número de la tarjeta no es válido";

/** `1228` → `12/28`: la barra se pone sola mientras se escribe. */
export function formatExpiry(value: string, previous = ""): string {
  const digits = digitsOnly(value).slice(0, 4);
  // Borrando justo después de la barra, se borra también el último dígito del mes.
  if (previous.endsWith("/") && value.length < previous.length) return digits.slice(0, 1);
  if (digits.length === 1 && Number(digits) > 1) return `0${digits}/`;
  if (digits.length < 2) return digits;
  if (digits.length === 2) return `${digits}/`;
  return `${digits.slice(0, 2)}/${digits.slice(2)}`;
}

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
    cvc: z.string().trim().regex(/^\d{3,4}$/, "El CVC tiene 3 dígitos (4 en American Express)"),
    name: z.string().trim().min(1, "Escribe el nombre que figura en la tarjeta").max(80),
  })
  .superRefine((card, ctx) => {
    if (!findTestCard(card.number) && !luhnValid(card.number)) {
      ctx.addIssue({ code: "custom", path: ["number"], message: INVALID_CARD });
    }
    if (card.cvc.trim().length !== cvcLengthOf(card.number)) {
      ctx.addIssue({ code: "custom", path: ["cvc"], message: `El CVC tiene ${cvcLengthOf(card.number)} dígitos` });
    }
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

/** `open`: venció con el pago automático desactivado; nadie intentó cobrarla. */
export const INVOICE_STATUSES = ["paid", "failed", "open", "refunded"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  paid: "Pagada",
  failed: "Pago fallido",
  open: "Pendiente de pago",
  refunded: "Reembolsada",
};

/** Una factura que todavía hay que pagar: la rechazó la tarjeta o espera el pago manual. */
export const UNPAID_INVOICE_STATUSES = ["failed", "open"] as const satisfies readonly InvoiceStatus[];

export function isUnpaidInvoice(status: InvoiceStatus): boolean {
  return (UNPAID_INVOICE_STATUSES as readonly InvoiceStatus[]).includes(status);
}

/** Desde cuántos días antes del vencimiento se puede renovar a mano. */
export const EARLY_RENEWAL_DAYS = 5;

export const autoRenewInput = z.object({ autoRenew: z.boolean() });
export type AutoRenewInput = z.infer<typeof autoRenewInput>;

/** Renovar antes del vencimiento: sin `card`, con la tarjeta guardada. */
export const renewInput = z.object({ card: cardInput.optional() });
export type RenewInput = z.infer<typeof renewInput>;

/** El próximo período, para el botón "Renovar ahora" y su página de pago. */
export const renewalView = z.object({
  /** Lo que se cobra, ya con el saldo a favor descontado. */
  total: z.number().int(),
  lines: z.array(invoiceLine),
  periodStart: z.string(),
  periodEnd: z.string(),
  /** Desde cuándo se puede pagar (5 días antes del vencimiento). */
  opensAt: z.string(),
  /** Ya se puede pagar: dentro de los 5 días, sin facturas pendientes ni cancelación. */
  available: z.boolean(),
});
export type RenewalView = z.infer<typeof renewalView>;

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
      /** Al vencer se cobra solo a la tarjeta guardada; si no, queda una factura pendiente. */
      autoRenew: z.boolean(),
      /** Solo con una suscripción pagada y al día que no se va a cancelar. */
      renewal: renewalView.nullable(),
    })
    .nullable(),
  invoices: z.array(invoiceView),
  state: billingState,
  /** Hasta cuándo se mantienen los límites del plan anterior tras bajar (§4.4). */
  downgradeGraceUntil: z.string().nullable(),
  /**
   * La empresa está en su prueba gratis: solo entonces se ven los avisos de que
   * el cobro es simulado y las tarjetas de prueba. Con un plan pagado, el pago se
   * presenta como uno real.
   */
  demoMode: z.boolean(),
  /** Controles de la demostración (§7.7), también solo durante la prueba. */
  demoControls: z.boolean(),
});
export type BillingAccount = z.infer<typeof billingAccount>;

export const advanceClockInput = z.object({ days: z.coerce.number().int().min(1).max(400) });
export type AdvanceClockInput = z.infer<typeof advanceClockInput>;
