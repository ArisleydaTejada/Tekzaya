import {
  BILLING_INTERVALS,
  CARD_BRAND_LABELS,
  cvcLengthOf,
  detectCardBrand,
  digitsOnly,
  findTestCard,
  formatCardNumber,
  formatExpiry,
  formatUsd,
  INVALID_CARD,
  isUnpaidInvoice,
  luhnValid,
  PLAN_CODES,
  TEST_CARDS,
  type BillingInterval,
  type CardBrand,
  type CardInput,
  type CheckoutInput,
  type InvoiceLine,
  type InvoiceView,
  type PlanCode,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { billingKeys, checkout, getBilling, getBillingAccount, getQuote, invoicePdfUrl, payInvoice, renewEarly } from "../api/billing";
import { ApiRequestError } from "../api/client";
import { ME_QUERY_KEY, useAuth } from "../auth/AuthContext";
import { PLAN_PATH } from "../auth/plan";
import { INPUT_CLASS, LABEL_CLASS } from "../components/AuthCard";
import { DemoModeNotice } from "../components/DemoModeNotice";
import { AlertIcon, ArrowLeftIcon, CardIcon, CheckIcon, DownloadIcon, LockIcon, ShieldIcon } from "../components/icons";
import { cardLabel, formatDate } from "./admin/BillingSections";

/**
 * Página de pago (plan SaaS F4, §7.4): los pasos arriba, el método de pago a la
 * izquierda y el pedido con el prorrateo a la derecha. El cobro siempre es
 * simulado, pero solo en modo prueba (empresa en su prueba gratis) se avisa y se
 * ofrecen las tarjetas de prueba; con un plan pagado se ve como un pago real.
 * La espera de 1 a 2 segundos es a propósito: que se sienta un pago.
 */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const oneOf = <T extends string>(value: string | null, options: readonly T[], fallback: T): T =>
  options.find((option) => option === value) ?? fallback;

interface CardForm {
  number: string;
  expiry: string;
  cvc: string;
  name: string;
}

/** `12/28` → mes y año. */
function parseExpiry(value: string): { expMonth: number; expYear: number } | null {
  const match = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(value.trim());

  return match ? { expMonth: Number(match[1]), expYear: Number(match[2]) } : null;
}

type CardErrors = Partial<Record<keyof CardForm, string>>;

interface CardValidation {
  card?: CardInput;
  errors: CardErrors;
}

function validate(form: CardForm): CardValidation {
  const errors: CardErrors = {};

  if (!findTestCard(form.number) && !luhnValid(form.number)) errors.number = INVALID_CARD;
  const expiry = parseExpiry(form.expiry);

  if (!expiry || expiry.expMonth < 1 || expiry.expMonth > 12) errors.expiry = "Escribe el vencimiento como MM/AA";

  const cvcLength = cvcLengthOf(form.number);
  const cvc = form.cvc.trim();

  if (cvc.length !== cvcLength || digitsOnly(cvc) !== cvc) errors.cvc = `El CVC tiene ${cvcLength} dígitos`;

  if (!form.name.trim()) errors.name = "Escribe el nombre que figura en la tarjeta";

  if (Object.keys(errors).length || !expiry) return { errors };

  return { card: { number: digitsOnly(form.number), ...expiry, cvc: form.cvc.trim(), name: form.name.trim() }, errors };
}

/** El primer error por campo que devuelve la API, o el mensaje general. */
function messageOf(error: Error): string {
  if (error instanceof ApiRequestError) {
    const first = Object.values(error.fields)[0]?.[0];

    return first ?? error.message;
  }

  return error.message;
}

export default function PagarPage() {
  const [params] = useSearchParams();
  const invoiceNumber = params.get("factura");
  const renewing = params.has("renovar");
  const account = useQuery({ queryKey: billingKeys.account, queryFn: getBillingAccount });
  const demoMode = account.data?.demoMode ?? false;
  const [done, setDone] = useState(false);
  const onPaid = () => setDone(true);

  return (
    <div className="mx-auto max-w-5xl pb-6">
      <div className="mb-6 flex items-center justify-between gap-4">
        <Link
          to={PLAN_PATH}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
        >
          <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
          Plan y facturación
        </Link>
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--content-ink-dim)]">
          <LockIcon className="h-3.5 w-3.5" aria-hidden="true" />
          Pago seguro
        </span>
      </div>
      <h1 className="sr-only">{invoiceNumber ? `Pagar la factura ${invoiceNumber}` : renewing ? "Renovar la suscripción" : "Pago"}</h1>
      <Steps current={done ? 3 : 2} />
      {invoiceNumber ? (
        <PayInvoice number={invoiceNumber} demoMode={demoMode} onPaid={onPaid} />
      ) : renewing ? (
        <RenewEarly demoMode={demoMode} onPaid={onPaid} />
      ) : (
        <PayPlan params={params} demoMode={demoMode} onPaid={onPaid} />
      )}
      {demoMode && <DemoModeNotice />}
    </div>
  );
}

const STEPS = ["Plan", "Pago", "Confirmación"] as const;

function Steps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol aria-label="Pasos del pago" className="mb-8 flex items-center justify-center gap-3 text-sm">
      {STEPS.map((label, i) => {
        const step = i + 1;
        const state = step < current || current === 3 ? "done" : step === current ? "current" : "next";

        return (
          <li key={label} className="flex items-center gap-3" aria-current={step === current ? "step" : undefined}>
            {i > 0 && (
              <span aria-hidden="true" className={`h-px w-8 sm:w-16 ${step <= current ? "bg-accent/60" : "bg-[var(--content-border)]"}`} />
            )}
            <span className="flex items-center gap-2">
              <span
                className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ${
                  state === "done"
                    ? "bg-accent text-white"
                    : state === "current"
                      ? "border-2 border-accent text-accent-ink"
                      : "bg-[var(--content-bg)] text-[var(--content-ink-dim)]"
                }`}
              >
                {state === "done" ? <CheckIcon className="h-3.5 w-3.5" aria-hidden="true" /> : step}
              </span>
              <span className={`hidden font-medium sm:inline ${state === "next" ? "text-[var(--content-ink-dim)]" : "text-accent-ink"}`}>
                {label}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

interface PayProps {
  demoMode: boolean;
  onPaid: () => void;
}

function PayPlan({ params, demoMode, onPaid }: PayProps & { params: URLSearchParams }) {
  const overview = useQuery({ queryKey: billingKeys.overview, queryFn: getBilling });
  const planCode = oneOf<PlanCode>(params.get("plan"), PLAN_CODES, "pro");
  const [interval, setInterval] = useState<BillingInterval>(oneOf(params.get("interval"), BILLING_INTERVALS, "month"));
  const plan = overview.data?.plans.find((p) => p.code === planCode);
  const input = { planCode, interval };
  const quote = useQuery({ queryKey: billingKeys.quote(input), queryFn: () => getQuote(input), retry: false });

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1.15fr_1fr]">
      <PaymentForm
        amount={quote.data?.total ?? null}
        disabled={!quote.data}
        demoMode={demoMode}
        onPaid={onPaid}
        pay={(card) => {
          const body: CheckoutInput = { ...input };

          if (card) body.card = card;

          return checkout(body);
        }}
      />
      <OrderSummary>
        <OrderItem
          title={`Plan ${plan?.name ?? ""}`}
          detail={plan ? (plan.limits.maxAgents === null ? "Técnicos sin límite" : `Hasta ${plan.limits.maxAgents} técnicos`) : ""}
        >
          <div
            role="radiogroup"
            aria-label="Período de facturación"
            className="mt-3 inline-flex rounded-lg border border-[var(--content-border)] bg-[var(--content-bg)] p-0.5"
          >
            {BILLING_INTERVALS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={interval === value}
                onClick={() => setInterval(value)}
                className={`rounded-md px-3 py-1 text-xs font-medium ${
                  interval === value ? "bg-accent text-white" : "text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
                }`}
              >
                {value === "month" ? "Mensual" : "Anual"}
              </button>
            ))}
          </div>
        </OrderItem>

        {quote.isLoading && <div role="status" aria-label="Calculando" className="h-36 animate-pulse rounded-xl bg-[var(--content-bg)]" />}
        {quote.isError && (
          <p role="alert" className="text-sm text-red">
            {messageOf(quote.error)}
          </p>
        )}
        {quote.data && (
          <>
            <Lines lines={quote.data.lines} total={quote.data.total} />
            {quote.data.creditAfter > 0 && (
              <p className="text-sm text-[var(--content-ink-dim)]">
                Te queda un saldo a favor de {formatUsd(quote.data.creditAfter)} para la próxima renovación.
              </p>
            )}
            {quote.data.downgradeGraceDays && (
              <p role="note" className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-[var(--content-ink)]">
                Usas más de lo que permite este plan. Tendrás {quote.data.downgradeGraceDays} días con los límites actuales para
                ajustarte; si después sigues por encima, la cuenta quedará en solo lectura hasta que te ajustes o mejores el plan.
              </p>
            )}
            <p className="text-xs text-[var(--content-ink-dim)]">
              Período: {formatDate(quote.data.periodStart)} al {formatDate(quote.data.periodEnd)}. Se renueva automáticamente con la
              tarjeta que uses; puedes cancelar cuando quieras.
            </p>
          </>
        )}
      </OrderSummary>
    </div>
  );
}

function PayInvoice({ number, demoMode, onPaid }: PayProps & { number: string }) {
  const account = useQuery({ queryKey: billingKeys.account, queryFn: getBillingAccount });
  const invoice = account.data?.invoices.find((item) => item.number === number.toUpperCase());
  // Al pagar, la factura se refresca ya pagada: la confirmación tiene que quedarse.
  const [paidHere, setPaidHere] = useState(false);

  if (account.isLoading) return <div role="status" aria-label="Cargando la factura" className="h-64 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;

  if (!invoice) return <p className="text-center text-sm text-red">No encontramos la factura {number}.</p>;

  if (!isUnpaidInvoice(invoice.status) && !paidHere) {
    return (
      <p className="text-center text-sm text-[var(--content-ink)]">
        La factura {invoice.number} ya está pagada.{" "}
        <Link to={PLAN_PATH} className="font-semibold text-accent-ink hover:underline">
          Volver a Plan y facturación
        </Link>
      </p>
    );
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1.15fr_1fr]">
      <PaymentForm
        amount={invoice.total}
        demoMode={demoMode}
        onPaid={onPaid}
        pay={async (card) => {
          const result = await payInvoice(invoice.number, card ? { card } : {});

          setPaidHere(true);

          return result;
        }}
      />
      <OrderSummary>
        <OrderItem title={`Factura ${invoice.number}`} detail={`Emitida el ${formatDate(invoice.issuedAt)}`}>
          {invoice.failureReason && <p className="mt-2 text-xs text-red">No se pudo cobrar: {invoice.failureReason}.</p>}
        </OrderItem>
        <Lines lines={invoice.lines} total={invoice.total} />
      </OrderSummary>
    </div>
  );
}

/** El próximo período, pagado antes de que venza (desde 5 días antes). */
function RenewEarly({ demoMode, onPaid }: PayProps) {
  const account = useQuery({ queryKey: billingKeys.account, queryFn: getBillingAccount });
  const sub = account.data?.subscription ?? null;
  // Al pagar, la cuenta se refresca con el período nuevo: la confirmación tiene que quedarse.
  const [paidHere, setPaidHere] = useState(false);
  const [renewal, setRenewal] = useState(sub?.renewal ?? null);
  const shown = renewal ?? sub?.renewal ?? null;

  if (account.isLoading) return <div role="status" aria-label="Cargando la renovación" className="h-64 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;

  if (!shown || (!shown.available && !paidHere)) {
    return (
      <p className="text-center text-sm text-[var(--content-ink)]">
        {shown ? `Podrás renovar por adelantado desde el ${formatDate(shown.opensAt)}.` : "No hay una renovación que pagar ahora."}{" "}
        <Link to={PLAN_PATH} className="font-semibold text-accent-ink hover:underline">
          Volver a Plan y facturación
        </Link>
      </p>
    );
  }

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1.15fr_1fr]">
      <PaymentForm
        amount={shown.total}
        demoMode={demoMode}
        onPaid={onPaid}
        pay={async (card) => {
          setRenewal(shown);
          const result = await renewEarly(card ? { card } : {});

          setPaidHere(true);

          return result;
        }}
      />
      <OrderSummary>
        <OrderItem title="Renovación anticipada" detail={`Del ${formatDate(shown.periodStart)} al ${formatDate(shown.periodEnd)}`}>
          <p className="mt-2 text-xs text-[var(--content-ink-dim)]">El período nuevo empieza cuando termina el actual: no pierdes ningún día.</p>
        </OrderItem>
        <Lines lines={shown.lines} total={shown.total} />
      </OrderSummary>
    </div>
  );
}

function OrderSummary({ children }: { children: ReactNode }) {
  return (
    <section
      aria-labelledby="tu-pedido"
      className="flex flex-col gap-4 rounded-2xl border border-accent/25 bg-[var(--content-surface)] bg-gradient-to-br from-accent/10 via-transparent to-transparent p-5 lg:sticky lg:top-6"
    >
      <h2 id="tu-pedido" className="font-display text-lg font-semibold text-[var(--content-ink)]">
        Tu pedido
      </h2>
      {children}
    </section>
  );
}

function OrderItem({ title, detail, children }: { title: string; detail: string; children?: ReactNode }) {
  return (
    <div className="flex gap-4 rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <span
        aria-hidden="true"
        className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-accent-dim font-display text-xl font-bold text-white"
      >
        T
      </span>
      <div className="min-w-0">
        <p className="font-semibold text-[var(--content-ink)]">{title}</p>
        <p className="text-xs text-[var(--content-ink-dim)]">{detail}</p>
        <p className="text-xs text-[var(--content-ink-dim)]">Tickets y Mantenimiento · precio fijo para toda la empresa</p>
        {children}
      </div>
    </div>
  );
}

function Lines({ lines, total }: { lines: InvoiceLine[]; total: number }) {
  return (
    <div className="rounded-xl border border-[var(--content-border)] bg-[var(--content-surface)] p-4">
      <h3 className="mb-3 text-sm font-semibold text-[var(--content-ink)]">Resumen</h3>
      <dl className="flex flex-col gap-2.5 text-sm">
        {lines.map((line, i) => (
          <div key={i} className="flex justify-between gap-4">
            <dt className="text-[var(--content-ink-dim)]">{line.description}</dt>
            <dd className={`shrink-0 tabular ${line.amount < 0 ? "text-green" : "text-[var(--content-ink)]"}`}>
              {line.amount < 0 ? `−${formatUsd(-line.amount)}` : formatUsd(line.amount)}
            </dd>
          </div>
        ))}
        <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-[var(--content-border)] pt-3">
          <dt className="font-medium text-[var(--content-ink)]">Total a pagar hoy</dt>
          <dd className="font-display text-xl font-bold tabular text-[var(--content-ink)]">{formatUsd(total)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** Marcas aceptadas, dibujadas en SVG para no depender de imágenes. */
function BrandMark({ brand }: { brand: CardBrand }) {
  const box = "h-5 w-8 shrink-0 rounded-[3px] border border-black/10 bg-white";

  if (brand === "visa") {
    return (
      <svg viewBox="0 0 32 20" className={box} role="img" aria-label="Visa">
        <text x="16" y="13.5" textAnchor="middle" fontSize="9" fontWeight="800" fontStyle="italic" fill="#1a1f71" fontFamily="Arial, sans-serif">
          VISA
        </text>
      </svg>
    );
  }

  if (brand === "mastercard") {
    return (
      <svg viewBox="0 0 32 20" className={box} role="img" aria-label="Mastercard">
        <circle cx="13" cy="10" r="5.5" fill="#eb001b" />
        <circle cx="19" cy="10" r="5.5" fill="#f79e1b" fillOpacity="0.9" />
      </svg>
    );
  }

  if (brand === "amex") {
    return (
      <svg viewBox="0 0 32 20" className={box} role="img" aria-label="American Express">
        <rect x="1" y="1" width="30" height="18" rx="2" fill="#2e77bc" />
        <text x="16" y="12.5" textAnchor="middle" fontSize="6.5" fontWeight="800" fill="#fff" fontFamily="Arial, sans-serif">
          AMEX
        </text>
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 32 20" className={box} role="img" aria-label="Discover">
      <text x="13" y="12" textAnchor="middle" fontSize="5" fontWeight="700" fill="#231f20" fontFamily="Arial, sans-serif">
        DISCOVER
      </text>
      <circle cx="27.5" cy="10" r="2.5" fill="#f48120" />
    </svg>
  );
}

const ACCEPTED: CardBrand[] = ["visa", "mastercard", "discover", "amex"];

const isAccepted = (brand: string): brand is CardBrand => ACCEPTED.some((accepted) => accepted === brand);

function PaymentOption({
  checked,
  onSelect,
  title,
  description,
  aside,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  title: string;
  description?: string;
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border transition-colors ${
        checked ? "border-accent/50 bg-accent/5 ring-1 ring-accent/30" : "border-[var(--content-border)] hover:border-accent/40"
      }`}
    >
      <label className="flex cursor-pointer items-center gap-3 px-4 py-3.5">
        <input type="radio" name="payment-method" checked={checked} onChange={onSelect} className="h-4 w-4 accent-accent" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-[var(--content-ink)]">{title}</span>
          {description && <span className="block text-xs text-[var(--content-ink-dim)]">{description}</span>}
        </span>
        {aside}
      </label>
      {checked && children && <div className="border-t border-[var(--content-border)] px-4 pb-4">{children}</div>}
    </div>
  );
}

function PaymentForm({
  amount,
  disabled = false,
  demoMode,
  onPaid,
  pay,
}: {
  amount: number | null;
  disabled?: boolean;
  demoMode: boolean;
  onPaid: () => void;
  /** Sin tarjeta, la API cobra a la guardada. */
  pay: (card: CardInput | null) => Promise<{ invoice: InvoiceView | null }>;
}) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const account = useQuery({ queryKey: billingKeys.account, queryFn: getBillingAccount });
  const saved = account.data?.subscription?.paymentMethod ?? null;
  const [useSaved, setUseSaved] = useState(true);
  const [form, setForm] = useState<CardForm>({ number: "", expiry: "", cvc: "", name: me?.name ?? "" });
  const [errors, setErrors] = useState<Partial<Record<keyof CardForm, string>>>({});
  const [paid, setPaid] = useState<InvoiceView | null>(null);
  const [declined, setDeclined] = useState<string | null>(null);
  const withSaved = Boolean(saved) && useSaved;

  const mutation = useMutation({
    mutationFn: async (card: CardInput | null) => {
      // La espera de una pasarela de verdad, para que el pago no parezca instantáneo.
      const [result] = await Promise.all([pay(card), wait(1000 + Math.random() * 1000)]);

      return result;
    },
    onSuccess: (result) => {
      setPaid(result.invoice);
      onPaid();
      // La cotización no: después del pago diría "ya tienes ese plan" junto a la confirmación.
      void queryClient.invalidateQueries({ queryKey: billingKeys.overview });
      void queryClient.invalidateQueries({ queryKey: billingKeys.account });
      void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
    },
    onError: (error) => setDeclined(messageOf(error)),
  });

  const fillCard = (number: string) => {
    const year = (new Date().getFullYear() + 3) % 100;
    setUseSaved(false);
    setErrors({});
    setDeclined(null);
    setForm((prev) => ({ ...prev, number: formatCardNumber(number), expiry: `12/${year}`, cvc: "123", name: prev.name || me?.name || "" }));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setDeclined(null);

    if (withSaved) {
      mutation.mutate(null);

      return;
    }

    const { card, errors: found } = validate(form);
    setErrors(found);

    if (card) mutation.mutate(card);
  };

  if (paid !== null || (mutation.isSuccess && !paid)) {
    return (
      <section
        role="status"
        aria-labelledby="pago-aprobado"
        className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-8 text-center"
      >
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green/15">
          <CheckIcon className="h-7 w-7 text-green" aria-hidden="true" />
        </span>
        <h2 id="pago-aprobado" className="mt-4 font-display text-xl font-semibold text-[var(--content-ink)]">
          Pago aprobado
        </h2>
        {paid && (
          <p className="mt-1 text-sm text-[var(--content-ink-dim)]">
            Se emitió la factura {paid.number} por {formatUsd(paid.total)}
            {paid.card ? ` con ${cardLabel(paid.card)}` : ""}.
          </p>
        )}
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link to={PLAN_PATH} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-white hover:bg-accent-dim">
            Volver a Plan y facturación
          </Link>
          {paid && (
            <a
              href={invoicePdfUrl(paid.number)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--content-border)] px-4 py-2 text-sm font-semibold text-[var(--content-ink)] hover:bg-[var(--content-bg)]"
            >
              <DownloadIcon className="h-4 w-4" aria-hidden="true" />
              Factura en PDF
            </a>
          )}
        </div>
      </section>
    );
  }

  const field = (key: keyof CardForm) => ({
    value: form[key],
    "aria-invalid": Boolean(errors[key]),
    "aria-describedby": errors[key] ? `card-${key}-error` : undefined,
    onChange: (event: { target: { value: string } }) => {
      const raw = event.target.value;
      setForm((prev) => ({
        ...prev,
        [key]:
          key === "number"
            ? formatCardNumber(raw)
            : key === "expiry"
              ? formatExpiry(raw, prev.expiry)
              : key === "cvc"
                ? digitsOnly(raw).slice(0, cvcLengthOf(prev.number))
                : raw,
      }));
    },
  });

  const fieldError = (key: keyof CardForm) =>
    errors[key] ? (
      <p id={`card-${key}-error`} className="mt-1 text-xs text-red">
        {errors[key]}
      </p>
    ) : null;

  const typedBrand = digitsOnly(form.number).length >= 2 ? detectCardBrand(form.number) : null;

  return (
    <div className="flex flex-col gap-6">
      <form
        onSubmit={onSubmit}
        aria-labelledby="metodo-de-pago"
        className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5 sm:p-6"
        noValidate
      >
        <h2 id="metodo-de-pago" className="font-display text-lg font-semibold text-[var(--content-ink)]">
          Método de pago
        </h2>
        <p className="mb-4 text-sm text-[var(--content-ink-dim)]">Todas las transacciones son seguras y están cifradas.</p>

        <div className="flex flex-col gap-3">
          {saved && (
            <PaymentOption
              checked={useSaved}
              onSelect={() => setUseSaved(true)}
              title={`Tarjeta guardada · ${cardLabel(saved)}`}
              description="La misma de las renovaciones."
              aside={isAccepted(saved.brand) ? <BrandMark brand={saved.brand} /> : null}
            />
          )}
          <PaymentOption
            checked={!withSaved}
            onSelect={() => setUseSaved(false)}
            title={saved ? "Otra tarjeta de crédito o débito" : "Tarjeta de crédito o débito"}
            description="Visa, Mastercard, Discover o American Express."
            aside={
              <span className="hidden gap-1 sm:flex">
                {ACCEPTED.map((brand) => (
                  <BrandMark key={brand} brand={brand} />
                ))}
              </span>
            }
          >
            <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-[1fr_7rem_6rem]">
              <div className="col-span-2 sm:col-span-3">
                <label htmlFor="card-number" className={LABEL_CLASS}>
                  Número de la tarjeta
                </label>
                <div className="relative">
                  <input
                    id="card-number"
                    inputMode="numeric"
                    autoComplete="cc-number"
                    placeholder="1234 1234 1234 1234"
                    className={`${INPUT_CLASS} pr-14 tabular`}
                    {...field("number")}
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
                    {typedBrand && isAccepted(typedBrand) ? (
                      <BrandMark brand={typedBrand} />
                    ) : (
                      <CardIcon className="h-5 w-5 text-[var(--content-ink-dim)]" aria-hidden="true" />
                    )}
                  </span>
                </div>
                {fieldError("number")}
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label htmlFor="card-name" className={LABEL_CLASS}>
                  Nombre en la tarjeta
                </label>
                <input id="card-name" autoComplete="cc-name" placeholder="Como aparece en la tarjeta" className={INPUT_CLASS} {...field("name")} />
                {fieldError("name")}
              </div>
              <div>
                <label htmlFor="card-expiry" className={LABEL_CLASS}>
                  Vencimiento
                </label>
                <input
                  id="card-expiry"
                  inputMode="numeric"
                  autoComplete="cc-exp"
                  placeholder="MM/AA"
                  maxLength={5}
                  className={INPUT_CLASS}
                  {...field("expiry")}
                />
                {fieldError("expiry")}
              </div>
              <div>
                <label htmlFor="card-cvc" className={LABEL_CLASS}>
                  CVC
                </label>
                <input
                  id="card-cvc"
                  inputMode="numeric"
                  autoComplete="cc-csc"
                  placeholder={cvcLengthOf(form.number) === 4 ? "1234" : "123"}
                  maxLength={cvcLengthOf(form.number)}
                  className={INPUT_CLASS}
                  {...field("cvc")}
                />
                {fieldError("cvc")}
              </div>
            </div>
          </PaymentOption>
        </div>

        {declined && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-[var(--content-ink)]">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-red" aria-hidden="true" />
            {declined}
          </p>
        )}

        <button
          type="submit"
          disabled={disabled || mutation.isPending}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-accent-dim disabled:cursor-not-allowed disabled:opacity-60"
        >
          {mutation.isPending ? (
            <>
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />
              Procesando pago…
            </>
          ) : (
            <>
              <LockIcon className="h-4 w-4" aria-hidden="true" />
              {amount === null ? "Pagar" : amount === 0 ? "Confirmar el cambio" : `Pagar ${formatUsd(amount)}`}
            </>
          )}
        </button>
        <p className="mt-3 text-center text-xs text-[var(--content-ink-dim)]">
          Al pagar aceptas los Términos del servicio y la Política de privacidad de Tekzaya.
        </p>
        <p className="mt-4 flex items-center justify-center gap-1.5 border-t border-[var(--content-border)] pt-4 text-xs text-[var(--content-ink-dim)]">
          <ShieldIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Nunca guardamos el número completo ni el CVC de tu tarjeta.
        </p>
      </form>

      {demoMode && <TestCards onUse={fillCard} />}
    </div>
  );
}

/** Solo en modo prueba (empresa en su prueba gratis). */
function TestCards({ onUse }: { onUse: (number: string) => void }) {
  return (
    <section aria-labelledby="tarjetas-de-prueba">
      <h2 id="tarjetas-de-prueba" className="mb-2 font-display text-base font-semibold text-[var(--content-ink)]">
        Tarjetas de prueba
      </h2>
      <p className="mb-3 text-xs text-[var(--content-ink-dim)]">
        Para probar rechazos y renovaciones fallidas. Cualquier fecha futura y cualquier CVC de 3 dígitos sirven. Otras tarjetas
        válidas también se aceptan y se aprueban: el cobro es simulado y nunca se cobra de verdad.
      </p>
      <ul className="flex flex-col divide-y divide-[var(--content-border)] rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)]">
        {TEST_CARDS.map((card) => (
          <li key={card.number} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="font-mono text-sm tabular text-[var(--content-ink)]">{formatCardNumber(card.number)}</p>
              <p className="text-xs text-[var(--content-ink-dim)]">
                {CARD_BRAND_LABELS[card.brand]} · {card.label}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onUse(card.number)}
              aria-label={`Usar la tarjeta ${formatCardNumber(card.number)}`}
              className="shrink-0 rounded-lg bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent-ink hover:bg-accent/20"
            >
              Usar
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
