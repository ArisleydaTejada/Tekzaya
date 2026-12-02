import { AVAILABILITY_STATES, AWAY_REASONS, DEFAULT_SETTINGS } from "@tekzaya/shared";
import { model, Schema } from "mongoose";
import { requireTenantId } from "../tenancy/context";
import { tenantPlugin } from "../tenancy/tenantPlugin";

// ── attachments ───────────────────────────────────────────────
const attachmentSchema = new Schema(
  {
    // Vacío mientras el archivo es un borrador: se sube ANTES de que el ticket
    // exista (formulario de nuevo ticket) y se enlaza al crearlo o al enviar el
    // mensaje. Un borrador sin enlazar solo lo ve quien lo subió.
    ticketId: { type: Schema.Types.ObjectId, ref: "Ticket" },
    messageId: { type: Schema.Types.ObjectId, ref: "Message" },
    /** Foto de un activo (módulo 2): la ve quien puede ver el equipo. */
    assetId: { type: Schema.Types.ObjectId, ref: "Asset" },
    /** Factura de un costo externo de una OT (plan A3): la ve quien ve la orden. */
    workOrderId: { type: Schema.Types.ObjectId, ref: "WorkOrder" },
    /** Foto de un repuesto: la ve quien puede ver ese almacén. */
    sparePartId: { type: Schema.Types.ObjectId, ref: "SparePart" },
    uploaderId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    fileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    /** Ruta en disco, fuera del directorio público: se sirve por endpoint protegido. */
    storageKey: { type: String, required: true },
  },
  { timestamps: true },
);
attachmentSchema.index({ tenantId: 1, ticketId: 1 });
attachmentSchema.index({ tenantId: 1, uploaderId: 1, ticketId: 1 });

attachmentSchema.plugin(tenantPlugin);
export const Attachment = model("Attachment", attachmentSchema, "attachments");

// ── notifications ─────────────────────────────────────────────
const notificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    type: { type: String, required: true },
    ticketId: { type: Schema.Types.ObjectId, ref: "Ticket" },
    // Avisos del módulo 2: enlazan al equipo o a la orden en vez de a un ticket.
    assetId: { type: Schema.Types.ObjectId, ref: "Asset" },
    workOrderId: { type: Schema.Types.ObjectId, ref: "WorkOrder" },
    sparePartId: { type: Schema.Types.ObjectId, ref: "SparePart" },
    title: { type: String, required: true },
    body: { type: String },
    readAt: { type: Date },
  },
  { timestamps: true },
);
notificationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });

notificationSchema.plugin(tenantPlugin);
export const Notification = model("Notification", notificationSchema, "notifications");

// ── availability_logs ─────────────────────────────────────────
// Alimenta la medida "Días de ausencia" de los reportes (spec §11).
const availabilityLogSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  state: { type: String, enum: AVAILABILITY_STATES, required: true },
  reason: { type: String, enum: AWAY_REASONS },
  from: { type: Date, required: true },
  to: { type: Date },
  changedById: { type: Schema.Types.ObjectId, ref: "User" },
});
availabilityLogSchema.index({ tenantId: 1, userId: 1, from: -1 });

availabilityLogSchema.plugin(tenantPlugin);
export const AvailabilityLog = model(
  "AvailabilityLog",
  availabilityLogSchema,
  "availability_logs",
);

// ── settings ──────────────────────────────────────────────────
// Un documento por empresa, con el id de la empresa como _id: no se puede duplicar
// y se encuentra sin índice (plan SaaS §3.5).
export function settingsId(): string {
  return String(requireTenantId("Configuración"));
}

const settingsSchema = new Schema(
  {
    _id: { type: String, default: settingsId },
    slaPolicies: { type: Schema.Types.Mixed, default: () => DEFAULT_SETTINGS.slaPolicies },
    businessHours: { type: Schema.Types.Mixed, default: () => DEFAULT_SETTINGS.businessHours },
    // Antes solo fechas; ahora { date, name, annual }. Mixed lee los dos.
    holidays: { type: [Schema.Types.Mixed], default: [] },
    autoCloseResolvedDays: { type: Number, default: DEFAULT_SETTINGS.autoCloseResolvedDays },
    onHoldReminderDays: { type: Number, default: DEFAULT_SETTINGS.onHoldReminderDays },
    onHoldAutoCloseDays: { type: Number, default: DEFAULT_SETTINGS.onHoldAutoCloseDays },
    aiEnabled: { type: Schema.Types.Mixed, default: () => DEFAULT_SETTINGS.aiEnabled },
    incidentDetection: {
      type: Schema.Types.Mixed,
      default: () => DEFAULT_SETTINGS.incidentDetection,
    },
    reportLimits: { type: Schema.Types.Mixed, default: () => DEFAULT_SETTINGS.reportLimits },
    maintenance: { type: Schema.Types.Mixed, default: () => DEFAULT_SETTINGS.maintenance },
  },
  { timestamps: true, _id: false },
);

settingsSchema.plugin(tenantPlugin);
export const Settings = model("Settings", settingsSchema, "settings");
