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
  luhnValid,
  PLAN_CODES,
  TEST_CARDS,
  type BillingInterval,
  type CardInput,
  type CheckoutInput,
  type InvoiceLine,
  type InvoiceView,
  type PlanCode,
} from "@tekzaya/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { billingKeys, checkout, getBilling, getBillingAccount, getQuote, invoicePdfUrl, payInvoice } from "../api/billing";
import { ApiRequestError } from "../api/client";
import { ME_QUERY_KEY, useAuth } from "../auth/AuthContext";
import { PLAN_PATH } from "../auth/plan";
import { INPUT_CLASS, LABEL_CLASS } from "../components/AuthCard";
import { AlertIcon, ArrowLeftIcon, CardIcon, CheckIcon, DownloadIcon, LockIcon } from "../components/icons";
import { PageHeader } from "../components/PageHeader";
import { cardLabel, formatDate } from "./admin/BillingSections";

/**
 * Página de pago simulado (plan SaaS F4, §7.4): el resumen con el prorrateo, las
 * tarjetas de prueba con un botón "Usar" y un formulario que solo acepta esas
 * tarjetas. La espera de 1 a 2 segundos es a propósito: que se sienta un pago.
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

  return (
    <div className="mx-auto max-w-5xl">
      <Link
        to={PLAN_PATH}
        className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
      >
        <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
        Plan y facturación
      </Link>
      <PageHeader
        title={invoiceNumber ? `Pagar la factura ${invoiceNumber}` : "Pago"}
        subtitle="Pasarela simulada: usa tu tarjeta o una de las de prueba."
      />
      <p
        role="note"
        className="mb-6 rounded-lg border border-amber/40 bg-amber/10 px-4 py-2 text-sm font-medium text-[var(--content-ink)]"
      >
        Modo demostración: no se realizan cobros reales.
      </p>
      {invoiceNumber ? <PayInvoice number={invoiceNumber} /> : <PayPlan params={params} />}
    </div>
  );
}

function PayPlan({ params }: { params: URLSearchParams }) {
  const overview = useQuery({ queryKey: billingKeys.overview, queryFn: getBilling });
  const planCode = oneOf<PlanCode>(params.get("plan"), PLAN_CODES, "pro");
  const [interval, setInterval] = useState<BillingInterval>(oneOf(params.get("interval"), BILLING_INTERVALS, "month"));
  const plan = overview.data?.plans.find((p) => p.code === planCode);
  const input = { planCode, interval };
  const quote = useQuery({ queryKey: billingKeys.quote(input), queryFn: () => getQuote(input), retry: false });

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.1fr]">
      <section aria-labelledby="resumen" className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5">
        <h2 id="resumen" className="font-display text-lg font-semibold text-[var(--content-ink)]">
          Plan {plan?.name ?? ""}
        </h2>
        <p className="text-sm text-[var(--content-ink-dim)]">Incluye Tickets y Mantenimiento. Los solicitantes no se cobran.</p>
        <p className="mt-1 text-sm text-[var(--content-ink)]">
          {plan ? (plan.limits.maxAgents === null ? "Técnicos sin límite." : `Hasta ${plan.limits.maxAgents} técnicos.`) : ""} Precio fijo
          para toda la empresa.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div role="radiogroup" aria-label="Período de facturación" className="flex rounded-lg border border-[var(--content-border)] p-0.5">
            {BILLING_INTERVALS.map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={interval === value}
                onClick={() => setInterval(value)}
                className={`rounded-md px-3 py-1 text-sm font-medium ${
                  interval === value ? "bg-accent text-white" : "text-[var(--content-ink-dim)] hover:text-[var(--content-ink)]"
                }`}
              >
                {value === "month" ? "Mensual" : "Anual"}
              </button>
            ))}
          </div>
        </div>

        {quote.isLoading && <div role="status" aria-label="Calculando" className="mt-4 h-24 animate-pulse rounded-lg bg-[var(--content-bg)]" />}
        {quote.isError && (
          <p role="alert" className="mt-4 text-sm text-red">
            {messageOf(quote.error)}
          </p>
        )}
        {quote.data && (
          <>
            <Lines lines={quote.data.lines} total={quote.data.total} />
            {quote.data.creditAfter > 0 && (
              <p className="mt-2 text-sm text-[var(--content-ink-dim)]">
                Te queda un saldo a favor de {formatUsd(quote.data.creditAfter)} para la próxima renovación.
              </p>
            )}
            {quote.data.downgradeGraceDays && (
              <p role="note" className="mt-3 rounded-lg border border-amber/40 bg-amber/10 px-3 py-2 text-sm text-[var(--content-ink)]">
                Usas más de lo que permite este plan. Tendrás {quote.data.downgradeGraceDays} días con los límites actuales para ajustarte;
                si después sigues por encima, la cuenta quedará en solo lectura hasta que te ajustes o mejores el plan.
              </p>
            )}
            <p className="mt-3 text-xs text-[var(--content-ink-dim)]">
              Período: {formatDate(quote.data.periodStart)} al {formatDate(quote.data.periodEnd)}. Se renueva solo con la tarjeta que uses.
            </p>
          </>
        )}
      </section>

      <PaymentForm
        amount={quote.data?.total ?? null}
        disabled={!quote.data}
        pay={(card) => {
          const body: CheckoutInput = { ...input };

          if (card) body.card = card;

          return checkout(body);
        }}
      />
    </div>
  );
}

function PayInvoice({ number }: { number: string }) {
  const account = useQuery({ queryKey: billingKeys.account, queryFn: getBillingAccount });
  const invoice = account.data?.invoices.find((item) => item.number === number.toUpperCase());
  // Al pagar, la factura se refresca ya pagada: la confirmación tiene que quedarse.
  const [paidHere, setPaidHere] = useState(false);

  if (account.isLoading) return <div role="status" aria-label="Cargando la factura" className="h-64 animate-pulse rounded-2xl bg-[var(--content-surface)]" />;

  if (!invoice) return <p className="text-sm text-red">No encontramos la factura {number}.</p>;

  if (invoice.status !== "failed" && !paidHere) {
    return (
      <p className="text-sm text-[var(--content-ink)]">
        La factura {invoice.number} ya está pagada.{" "}
        <Link to={PLAN_PATH} className="font-semibold text-accent-ink hover:underline">
          Volver a Plan y facturación
        </Link>
      </p>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.1fr]">
      <section aria-labelledby="resumen" className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5">
        <h2 id="resumen" className="font-display text-lg font-semibold text-[var(--content-ink)]">
          Factura {invoice.number}
        </h2>
        {invoice.failureReason && <p className="text-sm text-red">No se pudo cobrar: {invoice.failureReason}.</p>}
        <Lines lines={invoice.lines} total={invoice.total} />
      </section>
      <PaymentForm
        amount={invoice.total}
        pay={async (card) => {
          const result = await payInvoice(invoice.number, card ? { card } : {});

          setPaidHere(true);

          return result;
        }}
      />
    </div>
  );
}

function Lines({ lines, total }: { lines: InvoiceLine[]; total: number }) {
  return (
    <dl className="mt-4 flex flex-col gap-2 border-t border-[var(--content-border)] pt-4 text-sm">
      {lines.map((line, i) => (
        <div key={i} className="flex justify-between gap-4">
          <dt className="text-[var(--content-ink)]">{line.description}</dt>
          <dd className={`shrink-0 tabular ${line.amount < 0 ? "text-green" : "text-[var(--content-ink)]"}`}>
            {line.amount < 0 ? `−${formatUsd(-line.amount)}` : formatUsd(line.amount)}
          </dd>
        </div>
      ))}
      <div className="mt-1 flex justify-between gap-4 border-t border-[var(--content-border)] pt-3 font-display text-base font-semibold">
        <dt className="text-[var(--content-ink)]">Total a pagar hoy</dt>
        <dd className="tabular text-[var(--content-ink)]">{formatUsd(total)}</dd>
      </div>
    </dl>
  );
}

function PaymentForm({
  amount,
  disabled = false,
  pay,
}: {
  amount: number | null;
  disabled?: boolean;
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
      <section role="status" aria-labelledby="pago-aprobado" className="rounded-2xl border border-green/40 bg-green/10 p-6">
        <CheckIcon className="h-8 w-8 text-green" aria-hidden="true" />
        <h2 id="pago-aprobado" className="mt-2 font-display text-xl font-semibold text-[var(--content-ink)]">
          Pago aprobado
        </h2>
        {paid && (
          <p className="mt-1 text-sm text-[var(--content-ink)]">
            Se emitió la factura {paid.number} por {formatUsd(paid.total)}
            {paid.card ? ` con ${cardLabel(paid.card)}` : ""}.
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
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

  return (
    <div className="flex flex-col gap-6">
      <form
        onSubmit={onSubmit}
        aria-labelledby="datos-de-pago"
        className="rounded-2xl border border-[var(--content-border)] bg-[var(--content-surface)] p-5"
        noValidate
      >
        <h2 id="datos-de-pago" className="flex items-center gap-2 font-display text-lg font-semibold text-[var(--content-ink)]">
          <CardIcon className="h-5 w-5 text-accent-ink" aria-hidden="true" />
          Tarjeta
        </h2>

        {saved && (
          <fieldset className="mt-3 flex flex-col gap-2 text-sm text-[var(--content-ink)]">
            <legend className="sr-only">Con qué tarjeta pagar</legend>
            <label className="flex items-center gap-2">
              <input type="radio" name="card-source" checked={useSaved} onChange={() => setUseSaved(true)} />
              Usar la guardada: {cardLabel(saved)}
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="card-source" checked={!useSaved} onChange={() => setUseSaved(false)} />
              Otra tarjeta
            </label>
          </fieldset>
        )}

        {!withSaved && (
          <div className="grid grid-cols-2 gap-x-3">
            <div className="col-span-2">
              <label htmlFor="card-number" className={`${LABEL_CLASS} flex items-center justify-between`}>
                Número de la tarjeta
                {digitsOnly(form.number).length >= 2 && (
                  <span className="text-xs font-normal text-[var(--content-ink-dim)]">{CARD_BRAND_LABELS[detectCardBrand(form.number)]}</span>
                )}
              </label>
              <input
                id="card-number"
                inputMode="numeric"
                autoComplete="off"
                placeholder="4242 4242 4242 4242"
                className={`${INPUT_CLASS} tabular`}
                {...field("number")}
              />
              {fieldError("number")}
            </div>
            <div>
              <label htmlFor="card-expiry" className={LABEL_CLASS}>
                Vencimiento (MM/AA)
              </label>
              <input id="card-expiry" inputMode="numeric" autoComplete="off" placeholder="MM/AA" maxLength={5} className={INPUT_CLASS} {...field("expiry")} />
              {fieldError("expiry")}
            </div>
            <div>
              <label htmlFor="card-cvc" className={LABEL_CLASS}>
                CVC
              </label>
              <input
                id="card-cvc"
                inputMode="numeric"
                autoComplete="off"
                placeholder={cvcLengthOf(form.number) === 4 ? "1234" : "123"}
                maxLength={cvcLengthOf(form.number)}
                className={INPUT_CLASS}
                {...field("cvc")}
              />
              {fieldError("cvc")}
            </div>
            <div className="col-span-2">
              <label htmlFor="card-name" className={LABEL_CLASS}>
                Nombre en la tarjeta
              </label>
              <input id="card-name" autoComplete="off" className={INPUT_CLASS} {...field("name")} />
              {fieldError("name")}
            </div>
          </div>
        )}

        {declined && (
          <p role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-red/40 bg-red/10 px-3 py-2 text-sm text-[var(--content-ink)]">
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-red" aria-hidden="true" />
            {declined}
          </p>
        )}

        <button
          type="submit"
          disabled={disabled || mutation.isPending}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white hover:bg-accent-dim disabled:cursor-not-allowed disabled:opacity-60"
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
        <p className="mt-2 text-center text-xs text-[var(--content-ink-dim)]">
          Solo se guardan la marca y los últimos 4 dígitos; nunca el número completo ni el CVC.
        </p>
      </form>

      <section aria-labelledby="tarjetas-de-prueba">
        <h2 id="tarjetas-de-prueba" className="mb-2 font-display text-base font-semibold text-[var(--content-ink)]">
          Tarjetas de prueba
        </h2>
        <p className="mb-3 text-xs text-[var(--content-ink-dim)]">
          Para probar rechazos y renovaciones fallidas. Cualquier fecha futura y cualquier CVC de 3 dígitos sirven. Otras
          tarjetas válidas también se aceptan y se aprueban: el cobro es simulado y nunca se cobra de verdad.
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
                onClick={() => fillCard(card.number)}
                aria-label={`Usar la tarjeta ${formatCardNumber(card.number)}`}
                className="shrink-0 rounded-lg bg-accent/10 px-2.5 py-1 text-xs font-medium text-accent-ink hover:bg-accent/20"
              >
                Usar
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
