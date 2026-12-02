import { model, Schema } from "mongoose";

/**
 * Un registro desde la landing que espera la verificación del correo (plan SaaS
 * §5.4). Es de la plataforma, no de una empresa: la empresa aún no existe. Al
 * verificarse se crean la empresa y su administrador y el documento se marca
 * como usado. Reserva el subdominio mientras no caduca.
 */
const signupSchema = new Schema(
  {
    slug: { type: String, required: true, lowercase: true },
    companyName: { type: String, required: true },
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true },
    passwordHash: { type: String, required: true },
    /** Solo la huella del enlace, como en las invitaciones. */
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    verifiedAt: { type: Date },
    tenantId: { type: Schema.Types.ObjectId, ref: "Tenant" },
  },
  { timestamps: true },
);
signupSchema.index({ slug: 1, expiresAt: 1 });

export const Signup = model("Signup", signupSchema, "signups");

/** Lo que dura un enlace de verificación. */
export const SIGNUP_TTL_HOURS = 24;
