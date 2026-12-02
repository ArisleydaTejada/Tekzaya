import { AsyncResource } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { FEATURE_NOT_IN_PLAN, PLAN_FEATURE_LABELS, updateAccessInput, type PlanFeature, type UpdateAccessInput } from "@tekzaya/shared";
import { Router } from "express";
import multer from "multer";
import { requireAdmin } from "../../middleware/auth";
import { AppError } from "../../middleware/errors";
import { validateBody } from "../../middleware/validate";
import { Tenant } from "../../models/tenant.model";
import { requireTenantId } from "../../tenancy/context";
import { invalidateTenantCache } from "../../tenancy/resolveTenant";
import { sniffMimeType } from "../attachments/attachments.service";
import { currentEntitlements } from "../billing/entitlements";
import { accessSettingsOf, currentTenant, logoDir } from "./access.service";

/**
 * Administración → Acceso (plan SaaS §5.2): métodos de acceso, dominios, alta
 * automática, política de contraseña y marca del login.
 */
export const accessRouter = Router();
accessRouter.use("/admin/access", requireAdmin);

const notInPlan = (feature: PlanFeature) =>
  new AppError(403, FEATURE_NOT_IN_PLAN, `${PLAN_FEATURE_LABELS[feature]} no está incluido en tu plan. Mejora tu plan para usarlo.`);

accessRouter.get("/admin/access", async (_req, res) => {
  res.json(accessSettingsOf(await currentTenant()));
});

accessRouter.patch("/admin/access", validateBody(updateAccessInput), async (req, res) => {
  const input = req.body as UpdateAccessInput;
  const [tenant, ent] = await Promise.all([currentTenant(), currentEntitlements()]);

  if (
    (input.allowedDomains !== undefined || input.autoProvision !== undefined || input.passwordPolicy !== undefined) &&
    !ent.features.domainRestriction
  ) {
    throw notInPlan("domainRestriction");
  }
  if (input.branding !== undefined && !ent.features.branding) throw notInPlan("branding");

  // Con los métodos de lo guardado: puede llegar solo uno de los dos.
  const password = input.password ?? tenant.auth?.password !== false;
  const google = input.google ?? tenant.auth?.google !== false;
  if (!password && !google) {
    throw new AppError(422, "validation_error", "Deja al menos un método de acceso activo");
  }
  const domains = input.allowedDomains ?? tenant.auth?.allowedDomains ?? [];
  const autoProvision = input.autoProvision ?? tenant.auth?.autoProvision ?? false;
  // Sin dominios, el alta automática abriría la empresa a cualquier cuenta de Google.
  if (autoProvision && domains.length === 0) {
    throw new AppError(422, "validation_error", "El alta automática necesita al menos un dominio permitido");
  }

  const $set: Record<string, unknown> = {
    "auth.password": password,
    "auth.google": google,
    "auth.allowedDomains": [...new Set(domains)],
    "auth.autoProvision": autoProvision,
  };
  if (input.passwordPolicy) {
    $set["auth.passwordMinLength"] = input.passwordPolicy.minLength;
    $set["auth.passwordMaxAgeDays"] = input.passwordPolicy.maxAgeDays;
  }
  if (input.branding) {
    $set["branding.primaryColor"] = input.branding.primaryColor;
    $set["branding.loginMessage"] = input.branding.loginMessage || null;
  }
  await Tenant.updateOne({ _id: tenant._id }, { $set });
  invalidateTenantCache();

  res.json(accessSettingsOf(await currentTenant()));
});

// ── Logo ──────────────────────────────────────────────────────

const LOGO_BYTES = 512 * 1024;
const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const MIME_OF = Object.fromEntries(Object.entries(EXTENSION).map(([mime, ext]) => [ext, mime]));
const KEY = /^logo-[0-9a-f-]{36}\.(png|jpg|webp)$/;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LOGO_BYTES, files: 1 } });

async function removeLogo(tenantId: string, key: string | null | undefined): Promise<void> {
  if (key && KEY.test(key)) await unlink(path.join(logoDir(tenantId), key)).catch(() => undefined);
}

accessRouter.post("/admin/access/logo", (req, res, next) => {
  upload.single("file")(req, res, AsyncResource.bind((error: unknown) => {
    if (error instanceof multer.MulterError) {
      next(new AppError(413, "file_too_large", error.code === "LIMIT_FILE_SIZE" ? "El logo supera los 512 KB" : "No se pudo leer el logo"));
      return;
    }
    if (error) {
      next(error);
      return;
    }
    const file = req.file;
    if (!file) {
      next(new AppError(422, "validation_error", "Adjunta el logo en el campo «file»"));
      return;
    }
    const mime = sniffMimeType(file.buffer);
    const ext = mime ? EXTENSION[mime] : undefined;
    if (!ext) {
      next(new AppError(415, "unsupported_file_type", "El logo debe ser PNG, JPG o WebP"));
      return;
    }

    void (async () => {
      const ent = await currentEntitlements();
      if (!ent.features.branding) throw notInPlan("branding");
      const tenantId = String(requireTenantId("Logo"));
      const key = `logo-${randomUUID()}.${ext}`;
      await mkdir(logoDir(tenantId), { recursive: true });
      await writeFile(path.join(logoDir(tenantId), key), file.buffer);
      const previous = await Tenant.findByIdAndUpdate(tenantId, { $set: { "branding.logoKey": key } }).select("branding").lean();
      await removeLogo(tenantId, previous?.branding?.logoKey);
      invalidateTenantCache();
      res.json(accessSettingsOf(await currentTenant()));
    })().catch(next);
  }));
});

accessRouter.delete("/admin/access/logo", async (_req, res) => {
  const tenantId = String(requireTenantId("Logo"));
  const previous = await Tenant.findByIdAndUpdate(tenantId, { $unset: { "branding.logoKey": 1 } }).select("branding").lean();
  await removeLogo(tenantId, previous?.branding?.logoKey);
  invalidateTenantCache();
  res.json(accessSettingsOf(await currentTenant()));
});

/**
 * El logo de la empresa, sin sesión: lo muestra la pantalla de login. Solo si
 * el plan incluye marca propia.
 */
export const brandingRouter = Router();

brandingRouter.get("/branding/logo", async (_req, res) => {
  const [tenant, ent] = await Promise.all([currentTenant(), currentEntitlements()]);
  const key = tenant.branding?.logoKey;
  if (!ent.features.branding || !key || !KEY.test(key)) throw new AppError(404, "not_found", "Esta empresa no tiene logo");

  const file = path.join(logoDir(tenant._id), key);
  const info = await stat(file).catch(() => null);
  if (!info) throw new AppError(404, "not_found", "Esta empresa no tiene logo");

  res.type(MIME_OF[key.split(".").pop()!]!);
  res.setHeader("Content-Length", String(info.size));
  // La URL lleva `?v=<archivo>`: cambia con cada logo nuevo.
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  createReadStream(file).pipe(res);
});
