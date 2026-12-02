import {
  advanceClockInput,
  autoRenewInput,
  checkoutInput,
  renewInput,
  type AutoRenewInput,
  type RenewInput,
  payInvoiceInput,
  PLAN_CODES,
  quoteInput,
  type AdvanceClockInput,
  type BillingOverview,
  type CheckoutInput,
  type PayInvoiceInput,
  type PlanDefinition,
  type QuoteInput,
} from "@tekzaya/shared";
import { Router, type RequestHandler } from "express";
import { requireAdmin } from "../../middleware/auth";
import { AppError } from "../../middleware/errors";
import { validateBody } from "../../middleware/validate";
import { Invoice, Plan, type InvoiceDoc } from "../../models/billing.models";
import { advanceBillingClock, advanceToNextRenewal, endTrialNow, failNextRenewal, markPaidByTransfer } from "./demo.service";
import { currentEntitlements } from "./entitlements";
import { invoicePdf } from "./invoicePdf";
import {
  accountView,
  cancelSubscription,
  checkout,
  demoControlsEnabled,
  inDemoMode,
  parseInvoiceNumber,
  payInvoice,
  quote,
  renewEarly,
  resumeSubscription,
  setAutoRenew,
  toInvoiceView,
} from "./payments.service";
import { currentSubscription } from "./subscription.service";
import { usageSummary } from "./usage";

const router = Router();

/**
 * Administración → Plan y facturación (plan SaaS §4.5): plan actual, uso frente
 * a límites y el catálogo para comparar. La facturación es del administrador de
 * la empresa; el cambio de plan con pago llega con el cobro simulado (F4).
 */
router.get("/billing", requireAdmin, async (_req, res) => {
  const ent = await currentEntitlements();
  const [usage, subscription, plans] = await Promise.all([
    usageSummary(ent),
    currentSubscription(),
    Plan.find({ isPublic: true, isActive: true }).select("-_id -__v -createdAt -updatedAt").lean<PlanDefinition[]>(),
  ]);
  plans.sort((a, b) => PLAN_CODES.indexOf(a.code) - PLAN_CODES.indexOf(b.code));

  const body: BillingOverview = { entitlements: ent, subscription, usage, plans, billingMode: "simulated" };
  res.json(body);
});

// ── Cobro simulado (plan SaaS F4, §7) ─────────────────────────

/** Suscripción con su tarjeta, facturas y el tramo del impago. */
router.get("/billing/account", requireAdmin, async (_req, res) => {
  res.json(await accountView());
});

/** Lo que costaría un plan, con el prorrateo de los días que faltan (§7.4). */
router.post("/billing/quote", requireAdmin, validateBody(quoteInput), async (req, res) => {
  res.json(await quote(req.body as QuoteInput));
});

/** Elegir plan y pagar. Un rechazo responde 402 `payment_declined` y no cambia nada. */
router.post("/billing/checkout", requireAdmin, validateBody(checkoutInput), async (req, res) => {
  res.status(201).json({ invoice: await checkout(req.body as CheckoutInput) });
});

router.post("/billing/invoices/:number/pay", requireAdmin, validateBody(payInvoiceInput), async (req, res) => {
  res.json({ invoice: await payInvoice(String(req.params.number), (req.body as PayInvoiceInput).card) });
});

/** Pagar el próximo período desde 5 días antes del vencimiento. */
router.post("/billing/renew", requireAdmin, validateBody(renewInput), async (req, res) => {
  res.status(201).json({ invoice: await renewEarly((req.body as RenewInput).card) });
});

router.put("/billing/auto-renew", requireAdmin, validateBody(autoRenewInput), async (req, res) => {
  await setAutoRenew((req.body as AutoRenewInput).autoRenew);
  res.json(await accountView());
});

router.post("/billing/cancel", requireAdmin, async (_req, res) => {
  await cancelSubscription();
  res.json(await accountView());
});

router.post("/billing/resume", requireAdmin, async (_req, res) => {
  await resumeSubscription();
  res.json(await accountView());
});

/** PDF de demostración, con la leyenda "sin validez fiscal" (§7.5). */
router.get("/billing/invoices/:number/pdf", requireAdmin, async (req, res) => {
  const number = parseInvoiceNumber(String(req.params.number));
  const invoice = number === null ? null : await Invoice.findOne({ number }).lean<InvoiceDoc>();
  if (!invoice) throw new AppError(404, "not_found", "Esa factura no existe");
  const tenant = res.locals.tenant;
  const view = toInvoiceView(invoice);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${view.number}.pdf"`);
  res.send(
    invoicePdf({ invoice: view, company: { name: tenant.name, slug: tenant.slug }, timeZone: tenant.timezone, demo: inDemoMode(tenant) }),
  );
});

// ── Controles de la demostración (§7.7) ──────────────────────
// Viven aquí hasta que exista la consola de plataforma (F5), que los heredará.
// Fuera de producción, o con BILLING_DEMO_CONTROLS=true.

const requireDemoControls: RequestHandler = (_req, _res, next) => {
  if (demoControlsEnabled()) return next();
  next(new AppError(404, "not_found", "Los controles de demostración no están activos"));
};

router.post("/billing/demo/advance-clock", requireAdmin, requireDemoControls, validateBody(advanceClockInput), async (req, res) => {
  const result = await advanceBillingClock((req.body as AdvanceClockInput).days);
  res.json({ result, account: await accountView() });
});

router.post("/billing/demo/end-trial", requireAdmin, requireDemoControls, async (_req, res) => {
  const result = await endTrialNow();
  res.json({ result, account: await accountView() });
});

router.post("/billing/demo/fail-next-renewal", requireAdmin, requireDemoControls, async (_req, res) => {
  const result = await failNextRenewal();
  res.json({ result, account: await accountView() });
});

router.post("/billing/demo/invoices/:number/mark-paid", requireAdmin, requireDemoControls, async (req, res) => {
  const result = await markPaidByTransfer(String(req.params.number));
  res.json({ result, account: await accountView() });
});

/** Adelanta el reloj justo hasta la próxima renovación o el fin de la prueba. */
router.post("/billing/demo/next-renewal", requireAdmin, requireDemoControls, async (_req, res) => {
  const result = await advanceToNextRenewal();
  res.json({ result, account: await accountView() });
});

export default router;
