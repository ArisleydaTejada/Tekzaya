# Tekzaya · Documentación técnica

Tekzaya es una aplicación web para gestionar **solicitudes de soporte (tickets)** y el **mantenimiento de los equipos** de una organización, vendida como servicio por suscripción (SaaS) a muchas empresas. Está hecha en TypeScript, como un monorepo: la app de las empresas (React), la consola de plataforma (React), la página pública (Astro), la API (Node + Express) y un paquete compartido con las reglas y los tipos. Guarda los datos en MongoDB y avisa en tiempo real con Socket.IO.

> Para usar la aplicación, ver `GUIA_DE_USUARIO.md`. Para el detalle funcional completo, ver `Tekzaya_Especificacion.md`. Este documento explica **cómo está construida y por qué se decidió así**.

---

## 1. Arquitectura en una imagen

```mermaid
flowchart LR
    L[Landing<br/>Astro] -- "registro y precios" --> A
    U[App de la empresa<br/>React + Vite] -- "HTTP /api/v1<br/>(cookies de sesión)" --> A[API<br/>Node + Express]
    U <-- "Socket.IO<br/>avisos en vivo" --> A
    K[Consola de plataforma<br/>React + Vite] -- "HTTP /platform/v1" --> A
    A --> DB[(MongoDB<br/>datos por tenantId)]
    A --> F[/uploads/&lt;tenantId&gt;<br/>archivos adjuntos/]
    A -- "opcional" --> G[Gemini<br/>IA de Google]
    A -- "SMTP" --> M[Mailpit en desarrollo]
    U -- "opcional" --> GI[Google Identity]
    A -- "verifica el token" --> GI
    C[[Tareas programadas<br/>node-cron]] --> A
    S[[packages/shared<br/>reglas + tipos + validación]] -.usado por.- U
    S -.usado por.- A
    S -.usado por.- K
```

Cómo leerlo:

1. **La app de la empresa** (`{empresa}.tekzaya.com`) muestra las pantallas y pide datos a la API por HTTP. En desarrollo, Vite hace de proxy: el navegador llama a `/api/...` y Vite lo reenvía a la API (puerto 4000).
2. **La API** identifica la empresa, valida cada petición, comprueba permisos y límites del plan, lee y escribe en MongoDB y responde.
3. **Socket.IO** mantiene una conexión abierta para que la API avise al instante: un aviso nuevo, un ticket que cambió, un mensaje en la conversación.
4. **Las tareas programadas** corren dentro de la API: vigilan el SLA, cierran tickets olvidados, generan preventivos, lanzan alertas y cobran las renovaciones. Recorren las empresas una por una.
5. **La consola** es el panel del dueño de la plataforma: clientes, suscripciones, ingresos y auditoría. Tiene su propia sesión.
6. **La landing** es el sitio público con precios y registro de empresas nuevas.
7. **El paquete compartido** contiene las reglas que deben ser iguales en todos lados: estados, permisos, SLA, catálogo de planes y esquemas de validación.
8. **Gemini, Google y el correo** son opcionales: sin ellos, la aplicación funciona igual.

### 1.1 Tres aplicaciones, una API

```
tekzaya.com               → apps/landing   (sitio público, precios, registro)       puerto 4321
{empresa}.tekzaya.com     → apps/web       (la app de cada empresa)                 puerto 5173
console.tekzaya.com       → apps/console   (panel del dueño de la plataforma)       puerto 5175
api.tekzaya.com           → apps/api       (rutas /api/v1 y /platform/v1)           puerto 4000
```

- **La consola es una app aparte**, no una página más de `apps/web`: tiene otro público, otra sesión y otros permisos, y un fallo en la app de clientes no debe abrir la consola.
- La API es una sola, pero las rutas `/platform/v1/*` usan **otra cookie, otro secreto JWT y otra colección de usuarios** (`PlatformUser`).

---

## 2. Tecnologías

| Parte | Tecnología | Para qué se usa |
| --- | --- | --- |
| App y consola | React 19 + Vite 8 | Pantallas y servidor de desarrollo |
| App y consola | Tailwind CSS 4 | Estilos, colores y tema claro/oscuro |
| App y consola | TanStack Query | Pedir datos a la API y guardarlos en caché |
| App y consola | React Router 7 | Navegación entre páginas |
| App y consola | Recharts | Gráficas de Reportes y de la consola |
| App | Motion · Sonner | Animaciones · avisos emergentes (toasts) |
| App | dnd-kit | Arrastrar tarjetas en el Kanban (también con teclado) |
| Landing | Astro 7 | HTML estático, rápido y con buen SEO |
| API | Express 5 | Rutas HTTP |
| API | Mongoose 9 | Modelos y consultas a MongoDB |
| API | JSON Web Token + bcryptjs | Sesión en cookies y contraseñas cifradas |
| API | Socket.IO 4 | Tiempo real |
| API | node-cron | Tareas programadas |
| API | Multer | Subida de adjuntos |
| API | Nodemailer + Mailpit | Correo transaccional (capturado en desarrollo) |
| API | @google/genai | Funciones de IA con Gemini |
| API | google-auth-library | Verificar el inicio de sesión con Google |
| Compartido | Zod 4 | Validar los datos igual en la interfaz y en la API |
| Datos | MongoDB | Base de datos (local o Atlas) |
| Pruebas | Vitest + Supertest | Pruebas automáticas de la API y de las reglas |
| Pruebas | Playwright + axe | Pruebas en navegador y de accesibilidad |
| Calidad | oxlint | Revisión de código |

**Sin shadcn/ui.** La interfaz usa componentes propios que ya codifican `DESIGN.md`; mezclar otra biblioteca habría fragmentado el lenguaje visual.

---

## 3. Estructura del repositorio

```
Tekzaya/
├── apps/
│   ├── api/          → la API (Express + MongoDB + Socket.IO)
│   ├── web/          → la app de cada empresa (React + Vite)
│   ├── console/      → la consola de plataforma (React + Vite)
│   ├── landing/      → la página pública (Astro)
│   └── utils/        → Mailpit descargado a mano (no se versiona)
├── packages/
│   └── shared/       → reglas, tipos y validaciones que usan todos
├── e2e/              → pruebas en navegador (Playwright)
├── scripts/          → arranque de Mailpit y resumen de `npm run dev`
├── docs/             → especificación, guías, diseño y este documento
├── uploads/          → archivos adjuntos (no se versiona)
└── .env              → configuración local (no se versiona)
```

### La API (`apps/api/src`)

| Carpeta | Qué contiene |
| --- | --- |
| `index.ts` · `app.ts` | Arranque del servidor y registro de todas las rutas |
| `config/` | Lectura y validación de las variables de entorno |
| `tenancy/` | Contexto de empresa, plugin de aislamiento y `resolveTenant` |
| `middleware/` | Exigir sesión (`auth`), validar cuerpos (`validate`) y manejar errores |
| `models/` | Esquemas de MongoDB: empresas, usuarios, áreas, tickets, activos, planes, facturas… |
| `modules/` | Una carpeta por funcionalidad, con sus rutas, servicios y pruebas |
| `platform/` | Rutas, sesión, TOTP, métricas e instantáneas de la consola |
| `jobs/` | Tareas programadas (SLA, ciclo de vida, disponibilidad, preventivos, alertas, cobro) |
| `realtime/` | Servidor Socket.IO y sus salas |
| `mail/` | Envío de correos y plantillas |
| `migrations/` | Migraciones idempotentes (`001-tenancy`, `002-plans`, `003-billing`) |
| `seed/` | Datos de ejemplo para desarrollo y demostración |
| `perf/` | Medición de rendimiento con datos de carga |
| `test/` | Utilidades de prueba (base en memoria, usuarios de prueba) |

Módulos de `modules/`: `auth`, `me`, `access`, `signup`, `onboarding`, `admin`, `areas`, `tickets`, `notifications`, `stats`, `reports`, `settings`, `ai`, `attachments`, `assets`, `workOrders`, `spareParts`, `plans`, `maintenance`, `billing`, `demo`, `health`.

### La app de la empresa (`apps/web/src`)

| Carpeta | Qué contiene |
| --- | --- |
| `pages/` | Una pantalla por archivo: Tablero, Tickets, Detalle, Reportes, Activos, Órdenes, Repuestos, Preventivos, Mantenimiento, Administración, Perfil, Login, Registro, Pago… |
| `components/` | Piezas reutilizables: botones, modales, medidores, insignias, menús |
| `components/shell/` | El marco de la app: barra lateral, barra superior, campana, avisos de facturación |
| `api/` | Funciones que llaman a la API, una por recurso |
| `auth/` | Sesión actual y rutas protegidas |
| `realtime/` | Conexión Socket.IO y reacción a cada evento |
| `theme/` | Tema claro/oscuro |
| `lib/` | Utilidades: formatos de fecha, avisos (`notify`), enlaces |

### El paquete compartido (`packages/shared/src`)

| Archivo | Qué define |
| --- | --- |
| `enums.ts` | Estados, prioridades, roles y sus etiquetas en español |
| `ticket.ts` · `message.ts` · `user.ts` · `area.ts` | Forma de los datos y validación de entrada |
| `permissions/` | Quién puede hacer qué (una función por acción) |
| `sla/` | Cálculo de plazos en horario laboral |
| `notification.ts` · `realtime.ts` | Tipos de aviso y eventos del socket |
| `maintenance/` | Reglas del módulo de mantenimiento (costos, confiabilidad, calendario, alertas, consejos de IA) |
| `billing.ts` · `payments.ts` · `platform.ts` | Catálogo de planes, límites, tarjetas de prueba y permisos de la consola |
| `ai.ts` · `settings.ts` · `report.ts` · `stats.ts` | IA, configuración, reportes y estadísticas |

**Idea clave:** si una regla vive en `shared`, la interfaz y la API **no pueden** contradecirse. Por ejemplo, el mismo esquema Zod valida el formulario de login en el navegador y la petición en el servidor, y la misma `validateWidget` desactiva una opción en el panel de reportes y responde 422 en la API.

---

## 4. Multiempresa (tenants)

### 4.1 Modelo de aislamiento: base compartida con `tenantId`

Todas las empresas comparten una base de datos y cada documento lleva `tenantId`. Se eligió frente a "una base por empresa" (conexiones, índices y migraciones multiplicados) porque es simple y barato, y el riesgo de olvidar un filtro se controla con un plugin obligatorio. Todo el acceso pasa por el contexto de empresa, así que una empresa grande podría moverse a su propia base más adelante.

### 4.2 Cómo se identifica la empresa

- **Producción:** por subdominio. `acme.tekzaya.com` → empresa con `slug: "acme"`.
- **Desarrollo:** `localhost` entra en `DEV_TENANT` (por defecto `demo`). Para otra empresa, `http://<slug>.localhost:5173` (los navegadores lo resuelven solos) o la cabecera `X-Tenant`.
- **Subdominios reservados:** `www`, `app`, `api`, `console`, `admin`, `status`, `docs`, `mail`, `help` y palabras ofensivas.

### 4.3 Contexto de empresa en cada petición

1. **`resolveTenant`** (antes de `requireAuth`): lee el subdominio o la cabecera, busca el `Tenant` (con caché de 60 s), rechaza las empresas canceladas y lo guarda en `res.locals.tenant`. Las suspendidas sí pasan: su administrador tiene que poder entrar a pagar.
2. **`requireAuth`**: el JWT lleva `tid`. Si no coincide con la empresa de la petición, responde **401**. Un token de la empresa A no sirve en el subdominio de B.
3. **`AsyncLocalStorage`** (`tenancy/context.ts`) guarda `{ tenantId }` durante toda la petición, para no pasarlo de mano en mano.

### 4.4 Plugin de Mongoose obligatorio

`tenancy/tenantPlugin.ts` se aplica a todos los modelos excepto `Tenant`, `PlatformUser` y `Plan`:

- Añade `tenantId` obligatorio e indexado.
- En `find*`, `count*`, `update*`, `delete*` y `aggregate`, inyecta `{ tenantId }` desde el contexto.
- **Sin contexto, lanza un error** en vez de hacer una consulta sin filtro. Los jobs y scripts abren el contexto con `runAsTenant(tenantId, fn)`, o con `runAsPlatform(fn)` cuando cruzan empresas a propósito (solo la consola).
- En `save` e `insertMany`, rellena `tenantId` y rechaza si no coincide.

Lo que el plugin no cubre se revisó a mano: los `$lookup` de reportes y estadísticas, los vínculos entre tickets, activos y órdenes (deben ser de la misma empresa), los enlaces de acceso, el login con Google y el contexto que se envía a Gemini.

### 4.5 Lo demás que se separa por empresa

- **Índices únicos** compuestos con `tenantId`: el correo, el nombre de área y los números (`TK-`, `ACT-`, `OT-`, `REP-`) son únicos por empresa.
- **Contadores:** `_id` = `"<tenantId>:ticket"`. Cada empresa empieza en `TK-0001`.
- **Configuración:** `Settings._id` es el `tenantId`; se crea con valores por defecto la primera vez.
- **Adjuntos:** en `uploads/<tenantId>/`, con `size` guardado para medir el espacio.
- **Socket.IO:** salas `t:<tenantId>:user:<id>`, `t:<tenantId>:area:<id>` y `t:<tenantId>:ticket:<id>`.
- **Jobs:** recorren las empresas activas o en prueba (`forEachTenant`) con el horario y los festivos de cada una. Si una falla, se registra y siguen las demás.

Un recurso de otra empresa responde **404**, no 403, para no revelar que existe. `tenancy/isolation.test.ts` lo comprueba en todas las rutas.

---

## 5. Planes de suscripción y límites

### 5.1 Principios

1. **Un solo producto.** Todos los planes incluyen **Tickets y Mantenimiento**, con el vínculo entre ticket, activo y orden de trabajo. Ningún plan apaga un módulo.
2. **Precio fijo por plan, con un límite de técnicos.** No se cobra por técnico: para tener más, se sube de plan. Los **solicitantes son ilimitados**.
3. **Tres niveles**, que se diferencian por límites y funciones avanzadas.
4. **Prueba gratis de 14 días** del plan Profesional, sin tarjeta.

### 5.2 Catálogo

El catálogo inicial vive en `packages/shared/src/billing.ts` (`PLAN_CATALOG`); la semilla lo guarda en la base y la consola lo edita.

| | **Básico** | **Profesional** | **Empresa** |
|---|---|---|---|
| Precio mensual / anual | $20 / $200 | $60 / $600 | $120 / $1.200 |
| Técnicos | Hasta 5 | Hasta 50 | Sin límite |
| Administradores | 1 | 2 | 4 |
| Supervisores por área | 1 | 1 | 3 |
| Áreas | 2 | Ilimitadas | Ilimitadas |
| Activos | 100 | 2.000 | Ilimitados |
| Preventivos | 10 planes | Ilimitados | Ilimitados |
| Almacenamiento | 5 GB | 50 GB + 2 GB por técnico | 1 TB |
| IA (acciones al mes) | — | 500 | 5.000 |
| SLA configurable, asignación automática, repuestos, reportes propios | — | ✓ | ✓ |
| Marca propia, dominios permitidos, política de contraseña | — | ✓ | ✓ |
| SSO, dominio propio | — | — | ✓ (próximamente) |

La anual lleva 2 meses gratis. Los montos se guardan en centavos.

### 5.3 Cómo se aplican

- **`entitlementsOf(tenant)`** en `shared` une el plan y las excepciones pactadas (`limitsOverride`). `GET /me` lo devuelve para que la web no decida por su cuenta.
- **`requireFeature(...)`** responde 403 `feature_not_in_plan`; **`assertWithinLimit(...)`** responde 402 `limit_reached`.
- **Técnico = usuario que no es solicitante y no está desactivado.** Cuentan los administradores y las invitaciones pendientes (si no, se podría invitar sin límite). Desactivar a uno libera su lugar.
- **Al llegar al límite** no se borra ni se bloquea nada: solo se impide crear más, con un mensaje y un botón para mejorar el plan. Hay aviso dentro de la app al 80 % y al 100 %.
- **Funciones fuera del plan:** la entrada del menú sale con candado y explica qué plan la incluye.
- **La IA sin cupo** responde `null` y `/ai/status` se apaga: es un corte suave.
- **Al bajar de plan** con más uso del permitido, se dan 14 días con los límites anteriores (`Tenant.downgradeGrace`); las funciones se pierden al momento.
- **Empresa sin plan asignado:** sin límites. La migración `002-plans.ts` asigna uno.

| Límite o función | Dónde se comprueba |
|---|---|
| Técnicos y administradores | `POST /users` y `PATCH /users/:id` al reactivar o cambiar de rol |
| Áreas | `POST /admin/areas` y reactivar un área |
| Activos | `POST /assets` (los dados de baja no cuentan) |
| Preventivos | `POST /maintenance-plans` y reanudar uno (los pausados no cuentan) |
| Almacenamiento | `POST /attachments`, con el tamaño real |
| IA | Cada llamada al proveedor gasta una acción (`UsageCounter`) |
| Repuestos | `/spare-parts/*` y cargar repuestos a una OT |
| Reportes propios | Crear, editar y duplicar reportes guardados |
| SLA configurable | `PATCH /settings` rechaza cambios en plazos, jornada o festivos |

---

## 6. Acceso por empresa y alta de clientes

### 6.1 Login de cada empresa

`acme.tekzaya.com/login` muestra el logo, el nombre, el color y el mensaje de la empresa (Profesional o superior) y **solo los métodos que activó** (contraseña, Google). Si hay dominios permitidos, Google y las invitaciones rechazan otros correos.

**Administración → Acceso** (`modules/access`) configura métodos, dominios permitidos, alta automática de solicitantes por Google, política de contraseña (largo mínimo y caducidad desde el último cambio) y marca.

### 6.2 Registro de una empresa nueva

1. **Formulario** en `/registro` (o desde la landing): empresa, subdominio validado en vivo (`GET /public/slug-check`), y datos del administrador.
2. **Verificación del correo** con un enlace de un solo uso (`POST /public/verify-signup`). Crea la empresa en prueba de 14 días del plan Profesional y deja la sesión abierta en su subdominio.
3. **Asistente de 3 pasos** en `/bienvenida`: áreas, invitaciones y datos de ejemplo opcionales (que se borran con un botón).

**Buscar mi espacio** (`/encontrar`, `POST /public/lookup`) **envía las empresas por correo** en vez de mostrarlas: mostrarlas revelaría en qué empresas está registrado un correo.

### 6.3 Correo transaccional

Verificación, invitaciones, restablecimiento de contraseña, "Buscar mi espacio", avisos de cobro. En desarrollo los captura **Mailpit** (`http://localhost:8025`); sin Mailpit, la API imprime el correo con su enlace en la consola. Cambiar a un proveedor real solo exige otra `SMTP_URL`.

---

## 7. Cobro simulado

Tekzaya es un proyecto académico: **no se conecta ninguna pasarela real ni se mueve dinero**. Una pasarela ficticia se comporta como una real para poder demostrar prueba, pago, renovación, impago, suspensión y baja.

### 7.1 Diseño

- Interfaz `BillingGateway` (`modules/billing/gateway.ts`) con una sola implementación, **`SimulatedGateway`**. La interfaz deja claro dónde iría una pasarela real.
- `BILLING_MODE=simulated` es el único modo.
- Las pantallas de facturación, los correos de cobro y el PDF llevan la leyenda **"Modo demostración: no se realizan cobros reales"**.

### 7.2 Tarjetas de prueba

El formulario **solo acepta estos números**; cualquier otro se rechaza antes de llegar a la pasarela. No se guarda el número completo ni el CVC: solo la marca, los últimos 4 dígitos y el comportamiento.

| Número | Resultado |
|---|---|
| `4242 4242 4242 4242` | Aprobada, y las renovaciones también |
| `4000 0000 0000 0002` | Rechazada |
| `4000 0000 0000 9995` | Fondos insuficientes |
| `4000 0000 0000 0341` | Aprueba el primer pago y falla en la renovación |
| `5555 5555 5555 4444` | Mastercard aprobada |

### 7.3 Flujo y estados

1. **Administración → Plan y facturación → Elegir plan**: el total con prorrateo se calcula en vivo (`POST /billing/quote`).
2. **Página de pago** (`/facturacion/pagar`, `PagarPage.tsx`) con "Procesando pago…".
3. **La API** cobra (`POST /billing/checkout`): si se aprueba, crea la suscripción, pone la empresa en `active`, genera la factura `FAC-0001` y registra el evento.
4. **Renovación:** `billing.job.ts` (cada hora, idempotente) cobra los períodos vencidos con la tarjeta guardada.
5. **Cancelar** deja la suscripción activa hasta fin de período.

| Estado | La empresa puede… |
|---|---|
| `trialing` | Todo lo del plan de prueba |
| `active` | Todo lo de su plan |
| `past_due` (días 1 a 7) | Todo, con un aviso fijo arriba |
| `past_due` (días 8 a 14) | **Solo lectura** (403 `billing_read_only`) |
| `suspended` (día 15+) | Solo entra el administrador, a pagar (403 `billing_suspended`) |
| `canceled` | Datos guardados 90 días; luego baja lógica (`deletedAt`) |

Decisiones:

- **Una prueba que termina sin pagar** entra en el mismo período de gracia que un impago.
- **Una renovación fallida avanza el período igual**; al pagar la factura, la empresa vuelve a `active` sin cambiar fechas. Con una factura impaga no se puede cambiar de plan.
- **Bajar de plan no devuelve dinero: deja saldo a favor** para la siguiente renovación.
- **Cada suscripción guarda su precio** (`Subscription.unitAmount`): un cambio en el catálogo no toca a los clientes actuales hasta aplicarlo a mano (*grandfathering*).
- **El PDF de la factura se genera sin dependencias** y dice "Documento de demostración sin validez fiscal".

### 7.4 Controles de la demostración

Para enseñar el ciclo sin esperar días: ir a la próxima renovación, adelantar el reloj de facturación N días (`billingClockOffsetDays`, no afecta al SLA), forzar un pago fallido, marcar una factura como pagada y terminar la prueba. Se ven en Plan y facturación fuera de producción (o con `BILLING_DEMO_CONTROLS=true`) y en la consola.

---

## 8. Consola de plataforma

### 8.1 Acceso

- Colección `platform_users` con roles `owner`, `support` y `finance`, sin registro público. El primer dueño se crea con `npm run platform:operator`.
- **Verificación en dos pasos obligatoria** (TOTP propio, RFC 6238, sin dependencias). La contraseña sola no abre nada y un código usado no vale dos veces.
- Cookie `tkp_session` (ruta `/platform`), `PLATFORM_JWT_SECRET`, `aud: platform`, sesión de 8 horas.
- **Toda acción que cambia algo queda en `platform_audit_log`.** Permisos en `PLATFORM_PERMISSIONS` (`shared/platform.ts`).
- Va siempre en **tema claro**: con sus series, la variante oscura no pasaba el validador de paleta.

### 8.2 Pantallas

Resumen, Clientes, Detalle de cliente, Suscripciones, Planes, Facturación, Auditoría, Sistema y Operadores.

| Indicador | Cálculo |
|---|---|
| **MRR** | Suma de suscripciones activas normalizadas a un mes |
| **ARR** | MRR × 12 |
| **Conversión de prueba** | Pruebas que pasaron a `active` ÷ pruebas terminadas en 90 días |
| **Abandono (churn)** | Clientes que cancelaron en el mes ÷ clientes al inicio del mes |
| **ARPA** | MRR ÷ clientes de pago |
| **Usuarios activos** | Quien inició sesión (`lastLoginAt`) en el período |

**Salud del cliente** (`healthOf`): roja con pago pendiente, baja o sin actividad en 14 días; ámbar si cae el uso o llega a un límite.

### 8.3 De dónde salen los datos

- Las métricas **no se calculan en vivo** sobre todas las empresas: `platformSnapshot.job` (02:15) guarda una fila por empresa y día en `tenant_usage_daily`.
- El MRR y el abandono salen de `subscription_events`, un historial que solo crece.
- "Generar historial" (`npm run platform:history`) crea 14 empresas con 12 meses de eventos para que las gráficas tengan forma.

### 8.4 Suplantación

El operador elige a un usuario, escribe un motivo y recibe un enlace de **2 minutos y un solo uso** que se canjea en el subdominio de la empresa por una sesión de **30 minutos, de solo lectura** (403 `impersonation_read_only`), con una franja fija en pantalla. Queda en la auditoría de la plataforma **y** en la de la empresa.

---

## 9. Landing

`apps/landing` en Astro: HTML estático con los tokens y fuentes de `DESIGN.md`.

- **Secciones:** portada, el problema, el producto (Tickets, Mantenimiento y cómo se unen), cómo funciona, funciones, precios, preguntas, llamada final y pie. **Sin franja de logos de clientes**: no hay clientes reales y no se inventan.
- **Precios** leídos al compilar de `GET /api/v1/public/plans`, con el catálogo de `shared` si la API no responde: nunca hay dos tablas de precios distintas.
- **"¿Cuántos técnicos tiene tu equipo?"** señala el plan cuyo límite alcanza.
- **Capturas reales** de la app en AVIF y WebP con ancho y alto.
- **SEO:** canonical, Open Graph, `sitemap.xml`, `robots.txt` y datos estructurados `SoftwareApplication`.
- **Analítica sin cookies** (Plausible) solo si hay `PUBLIC_PLAUSIBLE_DOMAIN`.
- **Términos y privacidad**, aclarando que es un proyecto académico.
- Accesibilidad AA probada con axe, también a 360 px (`e2e/19-landing.spec.ts`).

---

## 10. Módulo de tickets

### 10.1 Qué hace

- **Ticket:** cualquier persona crea un ticket dirigido a un área que atiende tickets. El área lo asigna, conversa con el solicitante y lo resuelve.
- **Conversación:** respuestas **públicas** (las ve el solicitante) o **notas internas** (solo el área). Las notas se filtran **en la consulta**, nunca en el cliente.
- **Vistas:** Lista, Grupos y Kanban, con pestañas como Sin asignar, Asignados a mí, Mi área, Mis solicitudes, Resueltos y Todos.
- **Acciones:** asignar (manual o reparto automático), tomar, unirse, transferir, fusionar y separar duplicados, poner en espera, resolver, reabrir y encuesta CSAT.
- **Dónde está:** `apps/api/src/modules/tickets`, `apps/web/src/pages/TicketsPage.tsx` y `TicketDetailPage.tsx`.

### 10.2 Decisiones

- **Los permisos viajan con el ticket.** `GET /tickets/:id` devuelve un bloque `permissions` resuelto por el servidor; la interfaz pinta botones con él y el servidor vuelve a comprobar cada llamada.
- **Máquina de estados en el servidor:** `ALLOWED_TRANSITIONS` rechaza con 409 lo que el ciclo de vida no permite. El Kanban revierte la tarjeta si el servidor la rechaza.
- **Resolver exige nota de solución**, que se publica en la conversación.
- **Adjuntos:** el tipo se decide por los bytes reales del archivo, no por la extensión. Se suben como borrador y solo los enlaza quien los subió.
- **La fusión** pasa el solicitante del duplicado al principal (`additionalRequesterIds`), que **no** lee notas internas. Los mensajes de los duplicados no se copian: se consultan donde están. Deshacer la fusión corre el plazo lo que el ticket estuvo absorbido.
- **Transferir no reinicia el SLA** (el solicitante no eligió mal el área), pero limpia responsables y categoría.
- **Nadie se borra, se desactiva.** Al desactivar a una persona, sale de sus tickets; los que quedan sin responsable vuelven a *Abierto* y se avisa al supervisor. No se puede dejar la empresa sin administrador (409).
- **Invitaciones y restablecimiento:** el administrador nunca conoce contraseñas. De la base solo sale la huella SHA-256 del token; el enlace sirve una vez y caduca (7 días la invitación, 2 horas el restablecimiento).

### 10.3 Ciclo de vida

```mermaid
stateDiagram-v2
    [*] --> Abierto: se crea
    Abierto --> Asignado: se asigna
    Asignado --> EnProgreso: el responsable empieza
    EnProgreso --> EnEspera: se pide algo al solicitante
    EnEspera --> EnProgreso: el solicitante responde
    EnProgreso --> Resuelto: se entrega la solución
    Resuelto --> Cerrado: pasan los días sin quejas
    Resuelto --> Reabierto: el solicitante no está conforme
    Reabierto --> EnProgreso
    Abierto --> Cancelado
    Abierto --> Fusionado: era un duplicado
    Cerrado --> [*]
    Cancelado --> [*]
    Fusionado --> [*]
```

- **Estados activos:** Abierto, Asignado, En progreso, En espera y Reabierto.
- **Estados finales:** Cerrado, Cancelado y Fusionado.
- **Cierres automáticos:** un ticket *Resuelto* se cierra solo tras 3 días hábiles. Uno *En espera* recuerda al solicitante a los 5 días y se cierra a los 10. Todo se cambia en Configuración.
- **En el código:** los valores son en inglés (`open`, `in_progress`…) y las etiquetas en español están en `enums.ts`.

### 10.4 SLA (plazos de atención)

Cada prioridad tiene dos plazos, contados **solo en horario laboral** (por defecto de 08:00 a 18:00, sin fines de semana ni festivos, en la zona horaria de la empresa):

| Prioridad | Primera respuesta | Resolución |
| --- | --- | --- |
| Urgente | 15 min | 4 h |
| Alta | 1 h | 8 h |
| Media | 4 h | 24 h |
| Baja | 8 h | 72 h |

- **En tiempo / En riesgo / Vencido:** *En riesgo* al consumir el 75 % del plazo y *Vencido* al pasarlo.
- **Pausa:** el reloj se detiene *En espera* y para en *Resuelto*.
- **El estado se calcula al leer**, comparando fechas precalculadas (`responseRiskAt`, `resolutionDueAt`). El job no pinta la lista: existe para **avisar** una sola vez y para dejar constancia del incumplimiento (`responseBreached`, `resolutionBreached`).
- **Cambiar la política no recalcula los tickets existentes**: una edición no puede vencerlos de golpe.
- **El motor es una función pura** en `packages/shared/src/sla/`, con caché por día y zona horaria en `businessTime.ts` (bajó la lista del período de 3,4 s a 0,5 s con 10 000 tickets).

---

## 11. Módulo de mantenimiento de activos

### 11.1 Qué hace

- **Activos** (`ACT-0001`): inventario con foto, garantía, persona a cargo, ubicación y una línea de tiempo. Estados *Operativo*, *En reparación* y *De baja*.
- **Órdenes de trabajo** (`OT-0001`): correctivas (una avería) o preventivas, con lista de verificación, repuestos, servicios externos y costo. Estados: pendiente, asignada, en progreso, en espera, completada y cancelada.
- **Repuestos** (`REP-0001`): almacén por área con stock mínimo y libro de movimientos.
- **Preventivos:** planes que generan órdenes solas, con calendario de mes y semana.
- **Panel:** OT abiertas, preventivos de la semana y vencidos, repuestos bajo mínimo, costo del mes y alertas.
- **Enlace con tickets:** un ticket puede vincular un equipo y convertirse en orden de trabajo.

### 11.2 Modelo de datos

| Colección | Qué guarda |
|---|---|
| `assets` | Ficha del equipo: `areaId` (área responsable, quien lo mantiene), `usedByAreaId`, `custodianId`, `purchaseCost`, `warrantyUntil`, `status` |
| `asset_events` | Historial **solo de inserción**: alta, cambios de estado, falla, reparación, preventivo, movimiento, cambio de responsable, baja |
| `work_orders` | `type`, `assetId`, `areaId`, `ticketId?`, `planId?`, `status`, `assigneeIds`, `partsUsed[]`, `externalCosts[]`, `costTotal` |
| `maintenance_plans` | De un equipo o de un tipo en un área, con `checklist`, recurrencia, `mode` (`fixed` · `from_last`) y `nextDueAt` |
| `spare_parts` · `stock_movements` | Catálogo de repuestos y su libro (`in`, `consume`, `return`, `adjust`) |

`settings.maintenance` guarda la moneda (USD por defecto), los días de aviso de garantía, la regla de fallas repetidas (3 en 90 días) y la antelación de los preventivos.

### 11.3 Decisiones

- **Cada activo tiene un área responsable.** Reutiliza áreas, supervisores y el motor de permisos del módulo 1 sin roles nuevos.
- **La OT es una entidad aparte vinculada al ticket.** El ticket conserva su SLA y su conversación; la OT es la trastienda técnica. Al completarla, el ticket recibe un mensaje de sistema y se **sugiere** resolverlo, pero no se resuelve solo.
- **Un ticket vinculado no es todavía una falla.** La falla se registra al crear la OT correctiva, para no inflar el MTBF con quejas que no eran averías.
- **Los montos se guardan en centavos enteros** y se redondean una sola vez. Cambiar la moneda no convierte nada.
- **El historial es la verdad**; el estado del activo vive en la ficha para que la lista sea rápida.
- **El costo de la OT = repuestos + servicios externos.** El trabajo de los técnicos de la empresa no se registra ni se cobra. Un servicio externo es de precio cerrado o por hora (el servidor calcula el monto). `costTotal` se recalcula en la base con una sola actualización atómica.
- **Stock sin negativos:** se descuenta con un `$inc` condicionado (`stock >= qty`); dos consumos del último repuesto a la vez → uno pasa y el otro recibe 409. El costo se congela al consumir; las entradas mueven el promedio ponderado y los ajustes no.
- **Estado del equipo:** al abrir una correctiva se pregunta si queda fuera de servicio (sin respuesta marcada por defecto). Vuelve a *Operativo* solo cuando se cierra la última orden que lo tenía parado. "No tiene arreglo" lo da de baja.
- **Nada se borra:** un activo se da de baja (no con órdenes abiertas), un repuesto se desactiva, una OT se cancela.
- **Preventivos:** `fixed` sigue el calendario desde `startsOn` (el día 31 no deriva a 28); `from_last` cuenta desde la última completada. El job es idempotente (índice único `{planId, assetId, scheduledFor}`), no apila órdenes del mismo plan y, si estuvo parado, abre la ronda vencida y salta a la siguiente. Corre cada hora desde las 06:00 de la empresa.
- **Las OT no tienen SLA propio:** el plazo lo lleva el ticket. Un preventivo está vencido desde el día siguiente al programado.
- **El empleado nunca ve costos ni historial**; ve la ficha básica de los equipos que usa su área o tiene a cargo, con un botón para reportar una falla. Lo que no puede ver responde 404.

### 11.4 Métricas de confiabilidad

Viven como funciones puras en `shared/maintenance/reliability.ts` y se miden en **horas laborables**, con el mismo motor que el SLA:

| Medida | Cálculo |
|---|---|
| **MTBF** | Horas operativas ÷ fallas del período (una falla = una correctiva no cancelada) |
| **MTTR** | Horas de las paradas terminadas en el período ÷ cuántas son |
| **Disponibilidad** | Operativo ÷ (operativo + en reparación), sin contar el tiempo de baja |
| **Cumplimiento de preventivos** | Completados a tiempo ÷ programados en el período |

La fuente de reportes `maintenance` no usa `$group`: cada medida produce *hechos* (numerador y denominador) y se agregan como Σ o Σ÷Σ, así que un MTBF por tipo de equipo no es una media de medias.

---

## 12. Reportes

- **Plantillas y reportes propios:** plantillas por rol, más reportes que cada persona arma y guarda (los reportes son personales, no se comparten).
- **Doce tipos de gráfica** (barras, líneas, áreas, anillo, radar, mapa de calor, tabla, KPI…), con comparación con el período anterior.
- **Dos fuentes:** `tickets` y `maintenance`. Una gráfica sale de una sola fuente; un reporte puede mezclarlas. Los widgets guardados sin `source` son de tickets.
- **Filtros y salida:** por área, persona y período; CSV desde el servidor, PDF desde la impresión del navegador y PNG desde el SVG de la gráfica.
- **Dónde está:** `apps/api/src/modules/reports`, `stats` y `apps/web/src/pages/reportes/`.

Decisiones:

- **El alcance lo decide el servidor.** Un `userId` o `areaId` manipulado en el payload da 403. Un reporte guardado que pierde alcance se abre recortado (`scopeNarrowed`), no falla.
- **Cada medida se mide sobre su propia ventana:** "resueltos este mes" son los resueltos en el mes, no los creados.
- **Los totales no se suman de las filas:** se vuelven a medir sin dimensión. «Otros» solo suma recuentos.
- **Los períodos se cortan por calendario de la empresa**, no por ventana móvil.
- **Los duplicados fusionados quedan fuera de las métricas** pero salen en la lista.
- **El atraso se reconstruye con fechas**, no con el estado de hoy.
- **Los filtros de tiempo se miden en horas laborales**, con un techo de 10 000 filas.

---

## 13. Roles, seguridad y tiempo real

### 13.1 Roles

El rol base es **empleado**, **solicitante** o **administrador**. A eso se le suman dos banderas:

| Perfil | Cómo se define | Qué puede hacer |
| --- | --- | --- |
| Solicitante | `role: requester` | Crear tickets y seguir los suyos. Pertenece a un área sin atenderla; no admite ninguna bandera |
| Empleado | `role: employee` | Crear tickets, ver los suyos y trabajar los de su área |
| Supervisor de área | empleado + `isAreaSupervisor` | Todo lo de su área: asignar, transferir, cancelar, reportes del área |
| Supervisor de RRHH | empleado + `hasGlobalReadAccess` | Lo de un supervisor en su propia área, más estadísticas y reportes de todas las áreas en solo lectura. No lee los tickets de otras áreas: sus conversaciones pueden tener datos personales (supuesto 3 de la especificación, §18) |
| Administrador | `role: admin` | Todo dentro de su empresa, más usuarios, áreas, configuración, IA y facturación |
| Operador de plataforma | `platform_users` | Ver todas las empresas desde la consola. Nunca es usuario de una empresa |

El administrador elige el rol como un solo concepto ("Supervisor de RRHH") y la interfaz lo traduce a `role` + banderas.

Los permisos están en `packages/shared/src/permissions/` como funciones pequeñas (`canReplyPublicly`, `canWriteInternalNote`, `isSupervisorOf`…). La API las aplica en cada ruta; la interfaz las usa para no mostrar botones que no funcionarían. Cada fila de la matriz tiene su prueba.

### 13.2 El solicitante

**Pertenecer a un área no es lo mismo que atenderla.** `belongsToArea(actor, areaId)` dice si la persona está en esa área; `isAreaMember(actor, areaId)` dice si es **agente** de ella, y para un solicitante siempre es `false`. Casi todas las reglas pasan por `isAreaMember`, así que el solicitante queda fuera sin tocarlas una a una. Las consultas que filtran por `areaId` a mano (`visibilityFilter`, alcances de órdenes, planes y repuestos, la sala del área, los avisos del área, la carga para asignar) lo excluyen de forma explícita; `apps/api/src/modules/tickets/requester.test.ts` recorre esos puntos.

- Ve **Tablero**, **Nuevo ticket**, **Mis solicitudes**, **Reportes** (solo sus datos, perspectiva "Como solicitante") y la ficha básica de los **activos** que usa su área.
- Su tablero tiene cuatro tarjetas: abiertas, necesitan tu respuesta, sin respuesta aún y resueltas.
- **No se puede pasar a solicitante a alguien con tickets asignados** (409 `has_open_tickets`): primero hay que reasignarlos.

Las áreas tienen `receivesTickets`: solo las que lo tienen en `true` se aceptan como destino al crear o transferir y se le ofrecen a la IA. Administración avisa si un área atiende tickets pero no tiene a nadie que los resuelva.

### 13.3 Sesión y seguridad

- **Dos cookies `httpOnly`** emitidas para el host exacto de la empresa (nunca para `.tekzaya.com`): acceso de 15 minutos y renovación de 7 días. El JavaScript de la página no puede leerlas.
- **El JWT lleva `sub`, `tid` y `ver`** (versión de sesión): cambiar la contraseña cierra las demás sesiones.
- **Contraseñas** cifradas con bcrypt.
- **Bloqueo:** 5 intentos fallidos bloquean la cuenta 15 minutos; además hay límite por IP y por empresa y correo.
- **Validación:** cada entrada se valida con Zod antes de tocar la base.
- **Adjuntos:** fuera de la carpeta pública, solo por un endpoint que comprueba empresa y permisos.
- **Google:** la API verifica el token **y** que el correo sea de un usuario de esa empresa.
- **Respuestas que no revelan cuentas:** un token inventado, caducado o de otro propósito responde siempre igual.

### 13.4 Tiempo real y notificaciones

Al iniciar sesión, el navegador abre una conexión Socket.IO (con la misma cookie de sesión) y entra en tres tipos de **salas**:

- **La sala personal:** recibe sus avisos.
- **La sala de su área:** recibe los cambios en los tickets y órdenes del área (el solicitante no entra).
- **La sala de un ticket:** solo mientras tiene abierto su detalle, comprobado contra el motor de permisos.

Decisiones:

- **Por el socket no viaja contenido, solo el hecho de que algo cambió.** La pantalla vuelve a pedir los datos a la API, que filtra por permisos. La excepción son los avisos, que van a la sala privada.
- **Una nota interna no se anuncia en la sala del ticket**, porque ahí está el solicitante.
- **El aviso se guarda en MongoDB y después se emite**: nunca se ve un aviso que no esté guardado.
- **Nadie recibe el aviso de su propia acción.**

| Evento | Quién lo recibe |
| --- | --- |
| Ticket nuevo en el área | El supervisor, y todos los disponibles si es Urgente |
| Te asignaron un ticket | Los responsables nuevos |
| Respondieron a tu ticket | El solicitante |
| El solicitante respondió | Los responsables (o el supervisor si no hay) |
| Un compañero respondió o dejó una nota interna | Los demás responsables del ticket |
| SLA en riesgo / vencido | Los responsables y el supervisor |
| Orden asignada, preventivo por vencer o vencido, stock bajo, garantía por vencer, fallas repetidas | Los responsables o supervisores del área que mantiene el equipo |
| Límite del plan al 80 % y 100 % | El administrador de la empresa |

Lista completa en `packages/shared/src/notification.ts`.

### 13.5 Tareas programadas

| Tarea | Frecuencia | Qué hace |
| --- | --- | --- |
| SLA | cada 10 min | Marca tickets en riesgo o vencidos y avisa |
| Ciclo de vida | cada hora | Cierres automáticos y recordatorios |
| Disponibilidad | cada hora | Devuelve a "disponible" a quien terminó su ausencia |
| Preventivos | cada hora desde las 06:00 | Genera las órdenes preventivas y avisa |
| Alertas de mantenimiento | cada hora desde las 06:00 | Garantías por vencer y fallas repetidas, una vez por motivo |
| Cobro | cada hora | Renovaciones, fin de prueba, impago, suspensión y baja |
| Instantánea de plataforma | 02:15 | Una fila de uso por empresa y día para la consola |

Están en `apps/api/src/jobs/` y `platform/`. **Son funciones puras que reciben la hora**: las pruebas las llaman directamente y en `NODE_ENV=test` el planificador no arranca. Cada ejecución queda en `JobRun` para la pantalla Sistema de la consola. Si una tarea falla, no tumba la API: se reintenta en la siguiente pasada.

---

## 14. Inteligencia artificial (Gemini)

La IA **ayuda pero nunca es obligatoria**. Si no hay `GEMINI_API_KEY`, el plan no incluye IA o se agotó el cupo, las funciones no aparecen en pantalla y Administración → Configuración desactiva sus interruptores.

| Función | Dónde aparece | Qué hace |
| --- | --- | --- |
| Sugerir área | Crear ticket | Propone área y categoría a partir del texto |
| Clasificar | Detalle del ticket | Propone prioridad y categoría (en segundo plano) |
| Resumir | Detalle del ticket | Resume una conversación larga |
| Autocompletar | Respuesta | Sugiere cómo seguir escribiendo (Tab) |
| Detectar incidentes | Tablero y detalle | Agrupa tickets parecidos ("posible caída de red") |
| Reparar o reemplazar | Ficha del activo | Explica por qué conviene cambiar el equipo |
| Estimar reparación | Orden correctiva | Rango de costo a partir de reparaciones parecidas |

Decisiones:

- **Modelo `gemini-3.5-flash-lite`**, elegido midiendo (unos 0,7 s por sugerencia frente a unos 10 s de `flash`). Se cambia con `GEMINI_MODEL`.
- **`GET /ai/status` decide qué se pinta.** Sin IA no se monta ni un «analizando…» que no vaya a terminar.
- **Toda respuesta admite `null`.** Si Gemini falla o tarda (el autocompletado se descarta a los 1,5 s), la pantalla sigue funcionando.
- **Blindaje contra inyección de instrucciones** como decorador alrededor de cualquier proveedor: delimita el texto del usuario y valida la salida contra un esquema Zod.
- **El modelo elige por número de lista, nunca por identificador**, así no puede inventarse un `ObjectId`.
- **La IA propone y nunca pisa lo que decidió una persona.** Si un supervisor fijó la prioridad, la clasificación la deja y guarda su propuesta en `ai.suggestedPriority`.
- **La clasificación va detrás de la creación:** quien crea recibe su número al instante; una cola en memoria clasifica después y reintenta. El estado fiable está en el documento (`classificationStatus`).
- **El resumen se reutiliza hasta que la conversación avanza tres mensajes** y solo lo recibe quien lee notas internas.
- **La detección de incidentes preselecciona sin IA:** sin al menos dos tickets recientes parecidos, no se llama a Gemini.
- **La IA no inventa cifras** en mantenimiento. "¿Reparar o reemplazar?" lo decide una regla en código (`replacementReasons`: fallas repetidas o reparaciones ≥ 50 % del precio de compra); Gemini solo redacta, y `citesOnlyKnownNumbers` descarta la explicación si cita un número que no se le dio. La estimación usa la mediana y los percentiles 25–75 de las correctivas que Gemini elige como parecidas; con menos de 3 casos no hay estimación.
- **Control por función:** el administrador apaga cada una por separado.
- **Datos reales:** en el plan gratuito, Google puede usar el contenido enviado, y admite pocas peticiones por minuto.
- **Dónde está:** `apps/api/src/modules/ai/` y `packages/shared/src/ai.ts`.

---

## 15. Cómo ejecutar el proyecto

### Requisitos

- Node.js 20 o superior.
- MongoDB: local (`mongodb://localhost:27017`) o Atlas.
- Mailpit (opcional), descomprimido en `apps/utils/`.

### Pasos

```bash
# 1. Instalar dependencias (desde la raíz)
npm install

# 2. Crear la configuración
cp .env.example .env          # Git Bash
# Copy-Item .env.example .env # PowerShell

# 3. Cargar datos de ejemplo
npm run seed

# 4. Levantar API, web, consola, landing y Mailpit a la vez
npm run dev
```

La semilla crea una empresa por plan. Todas las cuentas usan la contraseña `Tekzaya2026!`:

| Empresa | Dirección | Plan | Correos |
| --- | --- | --- | --- |
| Tekzaya Demo | http://localhost:5173 | Empresa | `@tekzaya.com` |
| Riot Games | http://riot.localhost:5173 | Profesional | `@riot.com` |
| Epic Games | http://epic.localhost:5173 | Básico | `@epicgames.com` |
| Beta Industrial | http://beta.localhost:5173 | Básico, en prueba | `@beta.com` |

| Cuenta (en Tekzaya Demo) | Perfil |
| --- | --- |
| arisleyda.tejada@tekzaya.com | Administradora (IT y Sistemas) |
| daury.guzman@tekzaya.com | Supervisor de área (IT y Sistemas) |
| elena.paredes@tekzaya.com | Supervisora de RRHH, lectura global |
| luis.fernandez@tekzaya.com | Técnico de IT |
| diego.castillo@tekzaya.com | Empleado (Ventas) |
| lucia.herrera@tekzaya.com | Solicitante |

En las otras empresas, las mismas personas con su dominio. La consola entra con `consola@tekzaya.com` y la clave TOTP `JBSWY3DPEHPK3PXPTEKZAYADEMOCONSO`.

**La semilla es reproducible, no congelada:** el generador tiene semilla fija, pero las fechas se calculan desde el momento de sembrar, para que los tickets "en riesgo" lo estén de verdad ese día. Se siembra la mañana de la presentación.

### Variables de entorno principales

| Variable | Para qué | ¿Obligatoria? |
| --- | --- | --- |
| `MONGODB_URI` | Conexión a la base | Sí |
| `PORT` · `WEB_ORIGIN` | Puerto de la API y origen permitido | Tienen valor por defecto |
| `ROOT_DOMAIN` · `DEV_TENANT` | Dominio de producción y empresa por defecto en local | Tienen valor por defecto |
| `JWT_SECRET` · `JWT_REFRESH_SECRET` · `PLATFORM_JWT_SECRET` | Firmar las sesiones de la app y de la consola | Solo en producción |
| `CONSOLE_ORIGIN` · `LANDING_ORIGIN` | Orígenes de la consola y de la landing | Tienen valor por defecto |
| `COMPANY_TIMEZONE` | Zona horaria inicial de la jornada del SLA | Tiene valor por defecto |
| `UPLOAD_DIR` | Carpeta de adjuntos | Tiene valor por defecto |
| `SMTP_URL` | Servidor de correo (Mailpit en desarrollo) | Tiene valor por defecto |
| `BILLING_MODE` · `BILLING_DEMO_CONTROLS` | Cobro simulado y sus controles | Tienen valor por defecto |
| `GEMINI_API_KEY` · `GEMINI_MODEL` | Funciones de IA | No |
| `GOOGLE_CLIENT_ID` · `ALLOWED_GOOGLE_DOMAIN` | Inicio de sesión con Google | No |
| `PUBLIC_SITE_URL` · `PUBLIC_APP_URL` · `PUBLIC_API_URL` · `PUBLIC_PLAUSIBLE_DOMAIN` | Compilación de la landing | No |

### Comandos útiles

| Comando | Qué hace |
| --- | --- |
| `npm run dev` | Todo junto, con recarga automática; muestra direcciones y cuentas |
| `npm run seed` | Borra y vuelve a crear los datos de ejemplo |
| `npm run seed:refresh --workspace @tekzaya/api` | Renueva las fechas de los datos sin reiniciarlos |
| `npm run seed:maintenance --workspace @tekzaya/api` | Vuelve a sembrar solo el módulo de mantenimiento |
| `npm run seed:plans --workspace @tekzaya/api` | Siembra el catálogo de planes (`--overwrite` para pisarlo) |
| `npm run migrate:tenancy` · `migrate:plans` · `migrate:billing` (`--workspace @tekzaya/api`) | Migraciones idempotentes de una base anterior |
| `npm run platform:operator --workspace @tekzaya/api` | Crea el primer dueño de la consola |
| `npm run platform:history --workspace @tekzaya/api` | Genera 12 meses de historial para la consola |
| `npm run typecheck` | Revisa los tipos en todos los paquetes |
| `npm run lint` | Revisa el código |
| `npm run build` | Compila para producción |
| `npm run perf` | Mide el rendimiento con datos de carga |

---

## 16. Pruebas y calidad

| Tipo | Herramienta | Dónde | Cómo correrlas |
| --- | --- | --- | --- |
| API (unitarias e integración) | Vitest + Supertest | `apps/api/src/**/*.test.ts` | `cd apps/api && npx vitest run` |
| Reglas compartidas | Vitest | `packages/shared/src/**/*.test.ts` | `npm run test` |
| Navegador (de extremo a extremo) | Playwright | `e2e/*.spec.ts` | `npm run test:e2e` |
| Accesibilidad | axe + Playwright | `e2e/accesibilidad.spec.ts` | incluida en `test:e2e` |
| Rendimiento | Script propio | `apps/api/src/perf/` | `npm run perf` |

- **Cada tipo de prueba usa su propia base:** `tekzaya_test`, `tekzaya_e2e` y `tekzaya_perf`. Las de la API conviene correrlas desde `apps/api`: desde la raíz pueden apuntar a la base de desarrollo y borrarla.
- **Las E2E arrancan su propia API y web** (puertos 4100 y 5174) **sin clave de Gemini**: cada recorrido prueba a la vez el producto y el modo sin IA. Las tarjetas de IA de mantenimiento se prueban con respuestas simuladas (`e2e/aiMocks.ts`).
- **Los selectores son de rol y de etiqueta**, no de clase CSS: si una prueba no encuentra un control por su nombre, un lector de pantalla tampoco.
- **axe audita las pantallas principales en los dos temas y a 360 px.**
- **Las pruebas de avisos** comprueban sobre todo **quién no** recibe un aviso: un aviso de más es una fuga de información.
- **Lo crítico tiene más pruebas:** SLA, permisos, aislamiento entre empresas (`tenancy/isolation.test.ts`, `tenantPlugin.test.ts`, `realtime.tenancy.test.ts`), stock concurrente, costos y cobro.

### Recorridos E2E

| # | Recorrido |
|---|---|
| 01–05 | Acceso, ciclo del ticket entre dos sesiones, Kanban (también con teclado), tiempo real y reportes por rol |
| 07–13 | Activos, de la avería al equipo reparado, órdenes, repuestos, preventivos, panel de mantenimiento e IA de mantenimiento |
| 14 | Solicitante |
| 15–19 | Plan y límites, registro de empresa, cobro con impago y recuperación, consola y landing |

### Rendimiento medido

Con 10 000 tickets, 1 000 activos y 10 000 órdenes: el tablero global responde en 127 ms, la bandeja más cara en 841 ms, las gráficas de reportes entre 95 y 273 ms, la lista del período con filtro de horas laborales en 499 ms, y la gráfica más pesada de mantenimiento (MTBF y MTTR por tipo) en 0,65 s. Todo dentro de los límites de la especificación (2 s para listas, 3 s para reportes).

---

## 17. Pendiente y fuera de alcance

Pendiente de construir:

- SSO (SAML / OIDC) y dominio propio del plan Empresa, y verificación en dos pasos para los administradores de empresa.
- Avisos de límite del plan por correo (hoy son dentro de la app).
- Borrado físico de una empresa dada de baja y exportación completa de sus datos.
- Copias de seguridad, monitoreo de errores y registros con `tenantId` para producción.
- Medir la landing con Lighthouse antes de publicarla.
- Menciones `@` en la conversación.

Ideas para después: códigos QR en los activos, mantenimiento por uso (horas de motor, páginas impresas), órdenes de compra y proveedores, depreciación contable, importación masiva de inventario y varias monedas con tipo de cambio.

---

## 18. Glosario rápido

| Término | Significado |
| --- | --- |
| Monorepo | Un solo repositorio con varios paquetes que se instalan juntos |
| Tenant | Una empresa cliente, con sus datos aislados |
| SLA | Plazo comprometido para responder y resolver un ticket |
| Responsable | Persona asignada a un ticket (puede haber varias) |
| Técnico | Usuario que atiende (no solicitante); es lo que limita cada plan |
| Nota interna | Mensaje del ticket que solo ve el área, nunca el solicitante |
| OT | Orden de trabajo de mantenimiento |
| Preventivo | Mantenimiento programado, antes de que algo falle |
| MTBF · MTTR | Tiempo medio entre fallas · tiempo medio de reparación |
| MRR · ARR | Ingreso recurrente mensual · anual |
| Toast | Aviso emergente que aparece abajo a la derecha y se va solo |
| Sala (socket) | Grupo de conexiones que reciben los mismos eventos en vivo |
| Seed | Script que carga datos de ejemplo en la base |
