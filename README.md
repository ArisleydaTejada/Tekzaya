# Tekzaya

Soporte interno y mantenimiento de activos en una sola herramienta, con IA.

- **Módulo 1 · Tickets:** un empleado reporta un problema, el área que corresponde lo atiende, el sistema mide los plazos (SLA) en horario laboral, avisa en tiempo real y genera reportes por rol.
- **Módulo 2 · Activos y mantenimiento:** inventario de equipos con fotos e historial, órdenes de trabajo con su costo, almacén de repuestos, mantenimientos preventivos, alertas y métricas (MTBF, MTTR, disponibilidad). Una queja sobre un equipo se convierte en orden de trabajo, y al completarla se resuelve el ticket.

> Los usuarios, tickets, equipos y métricas que trae la aplicación son **datos semilla de demostración**, no datos reales.

**¿No eres técnico?** La [**Guía de usuario**](docs/GUIA_DE_USUARIO.md) explica en lenguaje sencillo qué hace Tekzaya, cómo se usa cada pantalla y qué puede ver cada rol.

---

## Instalación en local (≈ 10 minutos)

### 1. Requisitos

| Herramienta | Versión | Comprobar |
|---|---|---|
| Node.js | 20 o superior (probado con 24) | `node -v` |
| npm | 10 o superior | `npm -v` |
| MongoDB Community | 7 o superior, como servicio local | Windows: `Get-Service MongoDB` |
| Mailpit (recomendado) | Cualquiera; se descarga aparte, ver [Correo](#correo-mailpit) | `http://localhost:8025` abre la bandeja |

¿Sin MongoDB instalado? Sirve también una base gratuita de **MongoDB Atlas**: se pega su cadena de conexión en `MONGODB_URI` (paso 3). En ese caso la aplicación necesita internet.

### 2. Descargar e instalar dependencias

```bash
git clone <url-del-repositorio> tekzaya
cd tekzaya
npm install
```

### 3. Configuración

```bash
cp .env.example .env              # Git Bash / macOS / Linux
Copy-Item .env.example .env       # PowerShell
```

Para probar en local **no hace falta tocar nada**: sin claves, la aplicación arranca con secretos de desarrollo y sin IA. Cada variable está explicada dentro de [`.env.example`](.env.example).

### 4. Datos de demostración

```bash
npm run seed
```

Crea 6 áreas, 15 personas y unos 100 tickets repartidos en los últimos 90 días: todos los estados del ciclo de vida, plazos en tiempo, en riesgo y vencidos, encuestas respondidas, un incidente detectado y una fusión de duplicados. Para el módulo 2 crea unos 60 equipos con 12 meses de historial, unas 170 órdenes de trabajo, 25 repuestos (2 bajo mínimo), 8 planes preventivos (1 vencido) y una multifuncional de Ventas con fallas repetidas. **Borra lo que hubiera en la base** y se puede repetir: el generador tiene semilla fija y las fechas se calculan desde el momento de sembrar, para que los plazos "en riesgo" lo estén de verdad ese día.

### 5. Arrancar

```bash
npm run dev
```

Levanta la API en `http://localhost:4000`, la web en **http://localhost:5173**, la consola de plataforma en **http://localhost:5175** y la página pública (landing) en **http://localhost:4321**. Abre la web e inicia sesión.

Si algo no carga, <http://localhost:5173/api/v1/health> dice si la API está viva y si llega a la base (`"db": "connected"`).

### Cuentas

Todas usan la contraseña **`Tekzaya2026!`**

| Rol | Correo | Qué ve |
|---|---|---|
| Administradora | `arisleyda.tejada@tekzaya.com` | Todo; configura usuarios, áreas, plazos e IA |
| Supervisor de área (IT) | `daury.guzman@tekzaya.com` | Los tickets y estadísticas de su área; asigna. IT mantiene equipos: gestiona activos, órdenes, repuestos y preventivos |
| Supervisora de RRHH | `elena.paredes@tekzaya.com` | Lectura de todas las áreas, usuarios y configuración |
| Empleado (Ventas) | `diego.castillo@tekzaya.com` | Sus solicitudes; atiende lo de su área; ve los equipos que usa, sin costos |

Hay más cuentas de ejemplo en [`apps/api/src/seed/catalog.ts`](apps/api/src/seed/catalog.ts).

### Consola de plataforma

Es el panel del dueño de Tekzaya, aparte de la app de las empresas: clientes, suscripciones, ingresos (MRR), uso, planes, facturas y auditoría. Entra en **http://localhost:5175**.

- Correo **`consola@tekzaya.com`**, contraseña **`Tekzaya2026!`**.
- La verificación en dos pasos es obligatoria. Agrega en tu aplicación de códigos (Google Authenticator, Microsoft Authenticator, 1Password…) una cuenta con la clave **`JBSWY3DPEHPK3PXPTEKZAYADEMOCONSO`** y escribe el código de 6 dígitos que muestre.
- Para que las gráficas tengan historia, pulsa **Generar historial de demostración** en el Resumen (o `npm run platform:history --workspace @tekzaya/api`). Crea 14 empresas de ejemplo con 12 meses de altas, cambios y bajas; repetirlo no duplica nada.

Ese operador solo existe en la base de demostración. En una instalación nueva, el primer dueño se crea desde la terminal y configura su aplicación de códigos al entrar por primera vez:

```bash
npm run platform:operator --workspace @tekzaya/api -- --email yo@ejemplo.com --name "Mi nombre"
```

---

## Funciones opcionales

### Inteligencia artificial (Gemini)

Sin clave, la aplicación funciona entera: el ticket se crea con el área elegida a mano y prioridad *Media*, el módulo de mantenimiento muestra sus números y alertas sin las tarjetas de IA (*¿Reparar o reemplazar?* y *Estimar costo*), y las funciones de IA no aparecen en pantalla. Para activarla:

1. Crea una clave gratuita en <https://aistudio.google.com/apikey>.
2. Ponla en `GEMINI_API_KEY` del `.env` y reinicia `npm run dev`.

El plan gratuito admite pocas peticiones por minuto. Cada función se puede apagar por separado en *Administración → Configuración*.

### Correo (Mailpit)

Tekzaya envía correos para **verificar el registro de una empresa**, **invitar a personas**, **restablecer contraseñas** y **mandar los enlaces de "Buscar mi espacio"**. En desarrollo no se envían de verdad: los recibe [Mailpit](https://mailpit.axllent.org), un servidor de correo falso que los guarda y los muestra en una bandeja web local. Sirve cualquier dirección, aunque no exista.

**Mailpit no viene en el repositorio: cada quien lo descarga.**

1. Entra a <https://github.com/axllent/mailpit/releases/latest> y, en *Assets*, descarga el de tu sistema. En Windows es `mailpit-windows-amd64.zip`.
2. Descomprímelo en `apps/utils/` (el ejecutable queda en `apps/utils/mailpit.exe`; también sirve `apps/utils/mailpit/`). La carpeta `apps/utils/` está en `.gitignore`, así que el ejecutable no se sube por error.
3. `npm run dev` lo arranca solo junto con lo demás. Si ya estaba corriendo (o lo levantaste con Docker: `docker run -d -p 1025:1025 -p 8025:8025 axllent/mailpit`), lo detecta y no abre otro.
4. Los correos aparecen en **<http://localhost:8025>**.

No hace falta configurar nada: `SMTP_URL` ya apunta a `smtp://localhost:1025`.

**Sin Mailpit** la aplicación funciona igual. La API avisa en su consola que no pudo enviar el correo e imprime debajo el texto completo con el enlace, para copiarlo desde la terminal de `npm run dev`. Las pruebas automáticas no lo necesitan: guardan los correos en memoria.

Para probar el registro completo: abre <http://localhost:5173/registro>, crea una empresa, abre el correo en Mailpit y pulsa **Confirmar mi correo**. Se abre `http://<tu-empresa>.localhost:5173` con la sesión iniciada y el asistente de bienvenida.

### Cobro simulado

Tekzaya es un proyecto académico: **no hay pasarela real ni se mueve dinero**. En *Administración → Plan y facturación* se elige un plan y se paga en una página que solo acepta tarjetas de prueba (cualquier fecha futura y cualquier CVC de 3 dígitos):

| Número | Resultado |
|---|---|
| `4242 4242 4242 4242` | Aprobada, y las renovaciones también |
| `4000 0000 0000 0002` | Rechazada |
| `4000 0000 0000 9995` | Fondos insuficientes |
| `4000 0000 0000 0341` | Aprueba el primer pago y falla en la renovación |
| `5555 5555 5555 4444` | Mastercard aprobada |

Para enseñar una renovación o un impago sin esperar un mes, la misma pantalla tiene **Controles de la demostración** (fuera de producción, o con `BILLING_DEMO_CONTROLS=true`): ir a la próxima renovación, adelantar el reloj de facturación N días, terminar la prueba o forzar un pago fallido. Solo mueven la facturación de esa empresa, no el SLA.

Con una base anterior a este cambio, corre una vez `npm run migrate:billing --workspace @tekzaya/api`: da la tarjeta 4242 a las suscripciones pagadas que no tienen ninguna, para que su primera renovación no falle.

### Inicio de sesión con Google

Necesita un `GOOGLE_CLIENT_ID` de Google Cloud Console. Sin él, el botón responde con un aviso claro y el inicio de sesión por correo sigue funcionando.

---

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run dev` | API, web, consola, landing y Mailpit a la vez, con recarga en caliente; al arrancar muestra las direcciones y las cuentas de la semilla |
| `npm run seed` | Rehace los datos de demostración |
| `npm test` | Pruebas unitarias y de integración (Vitest + Supertest, contra MongoDB) |
| `npm run test:e2e` | Los recorridos de la defensa y la auditoría de accesibilidad en Chromium (Playwright) |
| `npm run perf` | Siembra 10 000 tickets, 1 000 activos y 10 000 órdenes de trabajo en una base aparte y mide contra los umbrales del spec §13 y del plan A7 |
| `npm run typecheck` | Comprobación de tipos de los tres paquetes |
| `npm run lint` | oxlint |

Las pruebas de integración usan la base `tekzaya_test`, las E2E `tekzaya_e2e` y la medición `tekzaya_perf`: ninguna toca los datos de la demo.

**Primera vez con las E2E:** si Playwright no encuentra el navegador, instálalo con `npx playwright install chromium`. Las E2E arrancan su propia API (puerto 4100) y su propia web (5174), así que se pueden correr con `npm run dev` abierto.

---

## Problemas frecuentes

| Síntoma | Causa y arreglo |
|---|---|
| `/api/v1/health` responde `db: disconnected` | MongoDB no está corriendo. En Windows: `Get-Service MongoDB` y `Start-Service MongoDB`. |
| `npm run seed` se queda esperando | Igual que arriba, o `MONGODB_URI` apunta a un servidor inalcanzable. |
| *Demasiados intentos desde este equipo* | Límite de 20 inicios de sesión por IP cada 15 min. Espera o reinicia la API. |
| Puerto 4000 o 5173 ocupado | Cambia `PORT` en `.env`; Vite elige otro puerto solo y lo indica en la consola. |
| No llega el correo de verificación o de invitación | Mailpit no está corriendo: arráncalo (ver [Correo](#correo-mailpit)) y vuelve a pedirlo. Mientras tanto, el enlace está impreso en la consola de la API. |
| *Secretos JWT de desarrollo* en la consola | Es un aviso, no un error. Para producción define `JWT_SECRET` y `JWT_REFRESH_SECRET`. |

---

## Estructura

```
apps/
  api/        Express 5 + Mongoose + Socket.IO + node-cron
  web/        React 19 + Vite + Tailwind 4 + TanStack Query + Recharts
  console/    Consola de plataforma (plan SaaS F5), mismo stack que la web
  landing/    Página pública con precios y registro (plan SaaS F6), en Astro
packages/
  shared/     Contrato Zod, motor de permisos y motor de SLA (lo usan los dos lados)
e2e/          Recorridos de la defensa y accesibilidad (Playwright + axe)
docs/         Especificación, plan de desarrollo, diseño y guía de la presentación
```

Documentación:

- [`docs/GUIA_DE_USUARIO.md`](docs/GUIA_DE_USUARIO.md): guía para usuarios no técnicos (roles, pantallas, plazos, mantenimiento, IA y preguntas frecuentes).
- [`docs/Tekzaya_Especificacion.md`](docs/Tekzaya_Especificacion.md): qué hace el producto y por qué.
- [`docs/PLAN_DESARROLLO.md`](docs/PLAN_DESARROLLO.md): fases, decisiones tomadas y su porqué (módulo 1).
- [`docs/PLAN_MODULO2_ACTIVOS.md`](docs/PLAN_MODULO2_ACTIVOS.md): plan y decisiones del módulo de mantenimiento de activos.
- [`docs/PRESENTACION.md`](docs/PRESENTACION.md): guía rápida para la defensa.
- [`docs/DESIGN.md`](docs/DESIGN.md): sistema de diseño.
