import { describe, expect, it } from "vitest";
import {
  billingPhase,
  cardInput,
  DAY_MS,
  detectCardBrand,
  findTestCard,
  formatCardNumber,
  formatExpiry,
  INVALID_CARD,
} from "./payments";

describe("tarjetas de prueba (plan SaaS §7.3)", () => {
  it("reconoce las cinco tarjetas de prueba con o sin espacios", () => {
    expect(findTestCard("4242 4242 4242 4242")?.behavior).toBe("success");
    expect(findTestCard("4000000000000341")?.behavior).toBe("renewal_fails");
    expect(findTestCard("5555-5555-5555-4444")?.brand).toBe("mastercard");
    expect(findTestCard("4111 1111 1111 1111")).toBeNull();
  });

  it("acepta cualquier número válido; rechaza uno inválido, vencido o con CVC mal escrito", () => {
    const year = new Date().getUTCFullYear() + 1;
    const ok = { number: "4242424242424242", expMonth: 12, expYear: year, cvc: "123", name: "Ana" };
    expect(cardInput.safeParse(ok).success).toBe(true);
    expect(cardInput.safeParse({ ...ok, number: "4111111111111111" }).success).toBe(true);
    expect(cardInput.safeParse({ ...ok, number: "378282246310005", cvc: "1234" }).success).toBe(true);
    expect(cardInput.safeParse({ ...ok, number: "378282246310005" }).success).toBe(false);
    expect(cardInput.safeParse({ ...ok, number: "4111111111111112" }).error?.issues[0]?.message).toBe(INVALID_CARD);
    expect(cardInput.safeParse({ ...ok, expYear: 2020 }).success).toBe(false);
    expect(cardInput.safeParse({ ...ok, cvc: "12" }).success).toBe(false);
  });

  it("agrupa el número de cuatro en cuatro (Amex, 4-6-5) y detecta la marca", () => {
    expect(formatCardNumber("4242424242424242")).toBe("4242 4242 4242 4242");
    expect(formatCardNumber("378282246310005")).toBe("3782 822463 10005");
    expect(detectCardBrand("5105105105105100")).toBe("mastercard");
    expect(detectCardBrand("6011111111111117")).toBe("discover");
  });

  it("pone la barra del vencimiento sola", () => {
    expect(formatExpiry("12")).toBe("12/");
    expect(formatExpiry("1228")).toBe("12/28");
    expect(formatExpiry("12/28")).toBe("12/28");
    expect(formatExpiry("3")).toBe("03/");
    expect(formatExpiry("12", "12/")).toBe("1");
  });
});

describe("tramos del impago (§7.6)", () => {
  const since = new Date("2026-11-01T12:00:00Z");
  const day = (n: number) => new Date(since.getTime() + n * DAY_MS);

  it("días 1 a 7 con todo, 8 a 14 solo lectura, desde el 15 suspendida", () => {
    expect(billingPhase("past_due", since, day(0))).toBe("grace");
    expect(billingPhase("past_due", since, day(6.9))).toBe("grace");
    expect(billingPhase("past_due", since, day(7))).toBe("read_only");
    expect(billingPhase("past_due", since, day(13.9))).toBe("read_only");
    expect(billingPhase("past_due", since, day(14))).toBe("suspended");
  });

  it("al día o suspendida a mano no dependen de la fecha", () => {
    expect(billingPhase("active", since, day(30))).toBe("ok");
    expect(billingPhase("trialing", null, day(30))).toBe("ok");
    expect(billingPhase("suspended", null, day(0))).toBe("suspended");
  });
});
