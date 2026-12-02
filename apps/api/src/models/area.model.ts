import { model, Schema } from "mongoose";
import { tenantPlugin } from "../tenancy/tenantPlugin";

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    isActive: { type: Boolean, default: true },
  },
  { _id: true },
);

// Las categorías van embebidas: son pocas y siempre se leen junto al área (spec §11).
const areaSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true },
    color: { type: String, required: true },
    isActive: { type: Boolean, default: true },
    // Las áreas anteriores al campo no lo tienen: se leen como `true`.
    receivesTickets: { type: Boolean, default: true },
    // Si sus supervisores también toman tickets. Las áreas anteriores al campo, sí.
    supervisorsAttend: { type: Boolean, default: true },
    categories: { type: [categorySchema], default: [] },
  },
  { timestamps: true },
);

// Dos empresas pueden tener cada una su área "IT".
areaSchema.index({ tenantId: 1, name: 1 }, { unique: true });
areaSchema.plugin(tenantPlugin);
export const Area = model("Area", areaSchema, "areas");
