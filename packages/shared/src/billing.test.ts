import { describe, expect, it } from "vitest";
import {
  downgradeConflicts,
  GB,
  limitFor,
  PLAN_CATALOG,
  priceFor,
  reachedThreshold,
  resolveEntitlements,
  type UsageRow,
} from "./billing";

const plan = (code: string) => PLAN_CATALOG.find((p) => p.code === code)!;

describe("entitlements", () => {
  it("sin plan: todo incluido y sin límites", () => {
    const ent = resolveEntitlements(null);
    expect(ent.planCode).toBeNull();
    expect(ent.limits.maxAgents).toBeNull();
    expect(Object.values(ent.features).every(Boolean)).toBe(true);
  });

  it("las excepciones pisan límites y funciones sin tocar el resto", () => {
    const ent = resolveEntitlements(plan("basic"), { maxAgents: 8, features: { spareParts: true } });
    expect(ent.limits.maxAgents).toBe(8);
    expect(ent.limits.maxAreas).toBe(2);
    expect(ent.features.spareParts).toBe(true);
    expect(ent.features.autoAssign).toBe(false);
  });

  it("el almacenamiento del Profesional crece con los técnicos", () => {
    const ent = resolveEntitlements(plan("pro"));
    expect(limitFor("storage", ent, 10)).toBe(70 * GB);
  });
});

describe("precios", () => {
  it("8 técnicos en Profesional anual = $2.400 (ejemplo del plan §4.2)", () => {
    expect(priceFor(plan("pro"), "year", 8)).toBe(240_000);
  });

  it("se cobra al menos el mínimo de técnicos del plan", () => {
    expect(priceFor(plan("pro"), "month", 1)).toBe(9_000);
  });
});

describe("avisos y bajadas de plan", () => {
  it("umbrales del 80 % y del 100 %", () => {
    expect(reachedThreshold(3, 5)).toBeNull();
    expect(reachedThreshold(4, 5)).toBe(80);
    expect(reachedThreshold(5, 5)).toBe(100);
    expect(reachedThreshold(99, null)).toBeNull();
  });

  it("de Profesional a Básico avisa lo que sobra y lo que se pierde", () => {
    const usage: UsageRow[] = [
      { key: "agents", label: "Técnicos", used: 8, limit: 50 },
      { key: "areas", label: "Áreas", used: 2, limit: null },
    ];
    const { overLimits, lostFeatures } = downgradeConflicts(usage, plan("basic"), resolveEntitlements(plan("pro")));
    expect(overLimits).toEqual([{ key: "agents", label: "Técnicos", used: 8, limit: 50, newLimit: 5 }]);
    expect(lostFeatures).toContain("spareParts");
    expect(lostFeatures).not.toContain("sso");
  });
});
