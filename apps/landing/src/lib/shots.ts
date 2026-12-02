import activoDark from "../assets/screens/activo-dark.jpg";
import activoLight from "../assets/screens/activo-light.jpg";
import cropCostoDark from "../assets/screens/crop-costo-dark.png";
import cropCostoLight from "../assets/screens/crop-costo-light.png";
import cropTicketDark from "../assets/screens/crop-ticket-dark.png";
import cropTicketLight from "../assets/screens/crop-ticket-light.png";
import kanbanDark from "../assets/screens/kanban-dark.jpg";
import kanbanLight from "../assets/screens/kanban-light.jpg";
import tableroDark from "../assets/screens/tablero-dark.jpg";
import tableroLight from "../assets/screens/tablero-light.jpg";
import ticketOtDark from "../assets/screens/ticket-ot-dark.jpg";
import ticketOtLight from "../assets/screens/ticket-ot-light.jpg";
import ticketsDark from "../assets/screens/tickets-dark.jpg";
import ticketsLight from "../assets/screens/tickets-light.jpg";
import type { ImageMetadata } from "astro";

/** Una captura en los dos temas: la página enseña la del tema que se está viendo. */
export interface ThemedShot {
  light: ImageMetadata;
  dark: ImageMetadata;
}

/** Capturas reales de la app con los datos de demostración, a 2160 × 1350. */
export const SHOTS = {
  tickets: { light: ticketsLight, dark: ticketsDark },
  kanban: { light: kanbanLight, dark: kanbanDark },
  tablero: { light: tableroLight, dark: tableroDark },
  activo: { light: activoLight, dark: activoDark },
  ticketOt: { light: ticketOtLight, dark: ticketOtDark },
} satisfies Record<string, ThemedShot>;

/** Piezas sueltas recortadas del elemento real: la tarjeta de un ticket y el costo de una orden. */
export const CROPS = {
  ticket: { light: cropTicketLight, dark: cropTicketDark },
  costo: { light: cropCostoLight, dark: cropCostoDark },
} satisfies Record<string, ThemedShot>;
