import { billingOverview, type BillingOverview } from "@tekzaya/shared";
import { apiFetch } from "./client";

export const billingKeys = {
  overview: ["billing", "overview"] as const,
};

export function getBilling(): Promise<BillingOverview> {
  return apiFetch("/billing", billingOverview);
}
