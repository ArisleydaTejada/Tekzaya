/**
 * Direcciones de la landing. En desarrollo apuntan a la app local; en producción
 * se fijan con variables `PUBLIC_*` al compilar.
 */
const env = import.meta.env;

/** La app de las empresas: `app.tekzaya.com` en producción. */
export const APP_URL = String(env.PUBLIC_APP_URL || "http://localhost:5173").replace(/\/$/, "");

/**
 * El registro de una empresa nueva (plan SaaS §5.4): el formulario del final de
 * la landing, que empieza la prueba de 14 días sin cambiar de pantalla.
 */
export const SIGNUP_URL = "/#prueba";

/** Entrar a un espacio existente. En producción, `app.tekzaya.com/encontrar` pide el correo. */
export const LOGIN_URL = String(env.PUBLIC_LOGIN_URL || `${APP_URL}/ingresar`);

/** De dónde se leen los precios al compilar (la misma API que cobra). */
export const API_URL = String(env.PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");

/** Analítica respetuosa (Plausible): sin dominio configurado no se carga nada. */
export const PLAUSIBLE_DOMAIN = String(env.PUBLIC_PLAUSIBLE_DOMAIN || "");

export const CONTACT_EMAIL = "hola@tekzaya.com";
