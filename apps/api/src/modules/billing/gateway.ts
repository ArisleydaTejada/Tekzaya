import { randomUUID } from "node:crypto";
import type { TestCardBehavior } from "@tekzaya/shared";

/**
 * Pasarela de pagos (plan SaaS §7.2). Solo existe la simulada: la interfaz deja
 * claro dónde iría una real (Stripe, PayPal…) sin que el resto del código dependa
 * de la simulación. Nunca recibe el número completo ni el CVC: la tarjeta llega
 * ya reducida a marca, últimos 4 y comportamiento.
 */

export interface GatewayCard {
  brand: string;
  last4: string;
  /** Comportamiento de la tarjeta de prueba (§7.3). */
  behavior: TestCardBehavior;
}

export type ChargeKind = "initial" | "change" | "renewal";

export interface ChargeRequest {
  tenantId: string;
  /** Centavos. */
  amount: number;
  currency: "USD";
  card: GatewayCard;
  kind: ChargeKind;
  description: string;
  /** Control de demostración: falla aunque la tarjeta sea buena. */
  forceFailure?: boolean;
}

export type ChargeResult = { ok: true; chargeId: string } | { ok: false; reason: string };

export interface BillingGateway {
  /** Abre una sesión de pago; en la simulación solo devuelve un identificador. */
  createCheckout(input: { tenantId: string; amount: number }): Promise<{ checkoutId: string }>;
  charge(input: ChargeRequest): Promise<ChargeResult>;
  /** Cambio de plan o de intervalo en una suscripción que ya existe. */
  changePlan(input: { tenantId: string; planCode: string; interval: string }): Promise<void>;
  cancel(input: { tenantId: string }): Promise<void>;
  refund(input: { chargeId: string; amount: number }): Promise<{ refundId: string }>;
}

const DECLINE_REASON: Partial<Record<TestCardBehavior, string>> = {
  declined: "Tarjeta rechazada",
  insufficient_funds: "Fondos insuficientes",
};

/** Decide como lo haría el banco, según la tarjeta de prueba. */
export class SimulatedGateway implements BillingGateway {
  async createCheckout(): Promise<{ checkoutId: string }> {
    return { checkoutId: `cs_sim_${randomUUID()}` };
  }

  async charge(input: ChargeRequest): Promise<ChargeResult> {
    if (input.forceFailure) return { ok: false, reason: "Tarjeta rechazada (fallo simulado)" };
    const declined = DECLINE_REASON[input.card.behavior];
    if (declined) return { ok: false, reason: declined };
    // La 0341 aprueba el primer pago y falla en cada renovación: así se demuestra el impago.
    if (input.card.behavior === "renewal_fails" && input.kind === "renewal") {
      return { ok: false, reason: "Tarjeta rechazada en la renovación" };
    }
    return { ok: true, chargeId: `ch_sim_${randomUUID()}` };
  }

  async changePlan(): Promise<void> {}

  async cancel(): Promise<void> {}

  async refund(): Promise<{ refundId: string }> {
    return { refundId: `re_sim_${randomUUID()}` };
  }
}

let gateway: BillingGateway = new SimulatedGateway();

export function billingGateway(): BillingGateway {
  return gateway;
}

/** Solo para las pruebas: espiar lo que llega a la pasarela. `null` vuelve a la simulada. */
export function setBillingGateway(next: BillingGateway | null): void {
  gateway = next ?? new SimulatedGateway();
}
