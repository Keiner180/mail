# Plataforma de Correo y Calendario Multi-Cuenta

Plataforma web full-stack construida con **Next.js 15 (App Router)**, **TypeScript** y **PostgreSQL / Prisma** para centralizar múltiples cuentas de correo electrónico (**Gmail / Google Workspace** y **Outlook / Hotmail / Office 365**) y gestionar un calendario híbrido con videollamadas de **Google Meet**, sobre una arquitectura multi-tenant con aprovisionamiento de credenciales OAuth, cifrado en reposo y panel de Super Administrador.

---

## ¿Qué hace el proyecto?

### 1. Bandeja de correo multi-cuenta y multi-proveedor (`/mail`)
- **Vinculación mediante OAuth 2.0 (sin contraseñas IMAP/SMTP ni API keys)**: cada usuario autoriza sus cuentas de **Google (Gmail / Google Workspace)** vía **Google OAuth 2.0** (`/api/auth/google/*`) y de **Microsoft (Outlook / Hotmail / Office 365)** vía **Microsoft Entra ID / OAuth 2.0** (`/api/auth/microsoft/*`), pudiendo alternar entre ellas desde la barra superior y definir una cuenta predeterminada (`POST /api/accounts/[id]/default`).
- **Operación y sincronización mediante APIs oficiales autenticadas con OAuth 2.0**: una vez obtenidos el `access_token` y `refresh_token` de OAuth 2.0, el backend realiza las operaciones de lectura, búsqueda, envío y gestión consumiendo **Gmail API v1** (Google) y **Microsoft Graph API v1.0** (Microsoft) con esos tokens `Bearer`.
- **Carpetas, búsqueda y paginación**: consulta `INBOX`, `STARRED`, `SENT`, `DRAFT`, `SPAM` y `TRASH` (y `SNOOZED` en Gmail), con búsqueda (`q`) y paginación por cursor (`pageToken` en Gmail / `@odata.nextLink` en Microsoft Graph).
- **Lectura segura**: al abrir un mensaje se marca automáticamente como leído en el proveedor y su HTML se sanitiza en el servidor antes de enviarse al cliente.
- **Redacción y envío**: admite `To`, `Cc`, `Bcc`, cuerpo HTML y texto plano, respuesta en hilos (`threadId`, `In-Reply-To`, `References`) y adjuntos de hasta **25 MB** por archivo.
- **Estado actual por proveedor**:
  - **Gmail API v1**: soporta listado, lectura, envío con adjuntos, marcado individual (`markRead`, `markUnread`, `star`, `unstar`, `archive`, `spam`, `trash`, `untrash`), eliminación permanente, **borradores** (`/api/mail/draft`), **acciones por lotes** (`/api/mail/batch`) y **descarga directa de adjuntos** (`/api/mail/attachment`).
  - **Microsoft Graph API v1.0 (Outlook)**: soporta listado, lectura, envío con adjuntos, marcar leído/no leído, destacar (`flag`), y eliminación de mensajes. *(Los endpoints de borradores, lotes y descarga de adjuntos operan actualmente contra Gmail API).*

### 2. Calendario híbrido y Google Meet (`/calendar`)
- **Vistas interactivas**: navegación por **Mes**, **Semana**, **Día** y **Agenda**, con búsqueda, colores, invitados, ubicación y eventos de día completo o por horario.
- **Modo híbrido (PostgreSQL + Google Calendar API v3)**:
  - Todos los eventos se almacenan en PostgreSQL (`calendar_events`).
  - Si el usuario tiene una cuenta de Google vinculada, `GET /api/calendar/events` sincroniza y fusiona los eventos remotos de Google Calendar con los locales (evitando duplicados mediante `googleEventId`).
  - Si no hay cuenta de Google conectada o la API de Calendar no está habilitada en el proyecto de Google Cloud, el calendario continúa funcionando en modo local sin bloquear al usuario (y muestra el enlace de activación cuando aplica).
- **Google Meet**: al crear o editar eventos con la opción de videollamada activa, solicita a Google Calendar `conferenceData` de tipo `hangoutsMeet` y almacena el `meetUrl` resultante.

### 3. Autenticación independiente, perfil y recuperación (`/auth/*`, `/profile`)
- Sistema propio de registro, inicio de sesión, cierre de sesión y edición de perfil/contraseña independiente de los proveedores OAuth vinculados.
- Recuperación de contraseña mediante token temporal (1 hora de vigencia) enviado por SMTP (`nodemailer`), con impresión del enlace en consola como fallback en desarrollo local.

### 4. Motor de aprovisionamiento multi-tenant (`ProvisioningEngine`)
- Al inicializar un usuario (`ProvisioningEngine.initializeUser`), crea automáticamente sus preferencias (`UserSettings`), asignación de cuota (`QuotaAllocation`) y su espacio empresarial (`Tenant` + `TenantMembership` con rol `OWNER`).
- Gestiona proyectos (`Project` con `projectNumber` único) y aplicaciones OAuth (`ProviderApplication`) bajo tres esquemas:
  - `CUSTOM_BYO`: credenciales OAuth propias configuradas por un proyecto/empresa.
  - `MANAGED_POOL`: pool de aplicaciones gestionadas con balanceo por menor cantidad de cuentas conectadas (`currentAccountCount < maxAccountLimit`).
  - `MANAGED_MASTER`: aplicación maestra global tomada desde las variables de entorno.
- **Política de cuentas**: en la configuración actual, `ProvisioningEngine.assertQuota()` habilita la conexión de cuentas y envío de correos sin bloqueos artificiales, mientras que la base de datos y los endpoints `/api/plans` y `/api/admin/tenants` soportan tiers (`STARTER`, `PRO_10`, `BUSINESS_25`, `ENTERPRISE`) y límites configurables por tenant.

### 5. Panel exclusivo de Super Administrador (`/admin`)
- Accesible únicamente para usuarios con rol `SUPER_ADMIN` o `PLATFORM_ADMIN` (validado en Server Component y en `/api/admin/*`).
- Presenta métricas globales (usuarios, cuentas Gmail/Microsoft, cuentas activas/expiradas, eventos y sesiones activas), directorio global de cuentas vinculadas, directorio de usuarios, disponibilidad y cuotas de referencia de los servicios cloud, y APIs para crear y administrar tenants (`/api/admin/tenants`).

### 6. Módulos y base preparados para expansión
- Las rutas `/users`, `/roles` e `/ia` visibles en la barra lateral son actualmente vistas *placeholder*; `/console` redirige a `/profile`.
- El repositorio incluye además paquetes base reutilizables bajo `packages/` (`contracts`, `database`, `providers/core`, `security`) y una definición de infraestructura distribuida en `infrastructure/docker/docker-compose.enterprise.yml` (PostgreSQL 16 + Redis 7 + Apache Kafka / Zookeeper) para escalamiento futuro.

---

## ¿Cómo lo hace? (Arquitectura y funcionamiento interno)

### Arquitectura general

```mermaid
flowchart LR
  U["Navegador (Next.js App Router + React 19)"] --> MW["src/middleware.ts (Rutas protegidas + Headers CSP/HSTS)"]
  MW --> API["Route Handlers (/api/*)"]
  API --> AUTH["Auth & Sesiones (src/lib/auth.ts)"]
  API --> PROV["ProvisioningEngine (src/lib/provisioning/engine.ts)"]
  API --> SEC["Seguridad (csrf.ts, sanitizer.ts, rate-limiter.ts)"]
  API --> GMAIL["Gmail & Calendar (src/lib/gmail, src/lib/calendar)"]
  API --> MS["Outlook Graph REST (src/lib/outlook)"]
  AUTH --> DB[("PostgreSQL 16 (Prisma ORM)")]
  PROV --> DB
  GMAIL --> GAPI["Google APIs (googleapis)"]
  MS --> GRAPH["Microsoft Graph v1.0 (fetch)"]
  API --> SMTP["SMTP (nodemailer)"]
```

### 1. Autenticación y gestión de sesiones (`src/lib/auth.ts`, `src/middleware.ts`)
- Las contraseñas se almacenan con `bcryptjs` (factor de costo `12`).
- Al iniciar sesión o registrarse se genera un token aleatorio de **48 bytes** (`crypto.randomBytes(48)`), se persiste su hash **SHA-256** en la tabla `sessions` con expiración a **14 días** (registrando `userAgent` e `ip`) y se entrega el token sin hash en una cookie de sesión (`httpOnly: true`, `sameSite: "lax"`, `secure: true` en producción).
- Al restablecer la contraseña mediante `/api/auth/reset-password`, una transacción Prisma actualiza el hash, marca el token de recuperación como usado y elimina todas las sesiones activas del usuario.
- `src/middleware.ts` redirige a `/auth/login` si falta la cookie en `/mail`, `/calendar`, `/profile`, `/users`, `/roles` o `/ia`. El acceso a `/admin` se valida directamente en servidor consultando `getSessionUser()` y verificando el rol (`SUPER_ADMIN` o `PLATFORM_ADMIN`).

### 2. Vinculación OAuth 2.0 y cifrado en reposo (`ProvisioningEngine`)

```mermaid
sequenceDiagram
  participant C as Cliente (UI)
  participant API as API (/api/auth/{provider})
  participant CSRF as security/csrf.ts
  participant P as Google / Microsoft OAuth
  participant PE as ProvisioningEngine
  participant DB as PostgreSQL

  C->>API: GET /api/auth/{provider}/url
  API->>CSRF: createSignedOAuthState(userId)
  Note right of CSRF: Payload base64url + firma HMAC-SHA256 (TTL 15 min)
  API-->>C: URL de consentimiento con state firmado
  C->>P: Usuario autoriza permisos
  P-->>API: GET /callback?code=...&state=...
  API->>CSRF: verifySignedOAuthState(state, userId)
  Note right of CSRF: Validación timingSafeEqual + expiración + userId
  API->>P: Intercambio de code por access_token + refresh_token + perfil
  API->>PE: bindAccount(userId, provider, tokens, profile)
  PE->>PE: resolveProviderApp() (CUSTOM_BYO -> MANAGED_POOL -> MANAGED_MASTER)
  PE->>PE: encryptText() con AES-256-GCM (iv:authTag:ciphertext)
  PE->>DB: Transacción: upsert ConnectedAccount + OAuthToken + AuditLog
```

- **Resolución de aplicación OAuth (`ProvisioningEngine.resolveProviderApp`)**:
  1. Si se especifica `projectId`, busca una `ProviderApplication` verificada de tipo `CUSTOM_BYO`.
  2. Si no existe, busca en `MANAGED_POOL` la app verificada con menor `currentAccountCount` por debajo de `maxAccountLimit`.
  3. Como respaldo final, usa o registra automáticamente `MANAGED_MASTER` a partir de las variables de entorno (`GOOGLE_*` / `MICROSOFT_*`).
- **Cifrado AES-256-GCM (`src/lib/crypto.ts`)**:
  - Toma `ENCRYPTION_KEY` (32 bytes en hex, o derivada a 256 bits vía SHA-256 si tiene otra longitud).
  - Por cada secreto genera un IV aleatorio de 12 bytes (96 bits), cifra con `aes-256-gcm` y guarda el resultado como `iv:authTag:ciphertext` tanto en `connected_accounts` como en `oauth_tokens`, además de registrar el evento `ACCOUNT_CONNECTED` en `audit_logs`.

### 3. Consumo de proveedores y refresco automático de tokens
- **Renovación transparente**:
  - En Google (`src/lib/gmail/oauth.ts`), `getAuthenticatedClient()` descifra los tokens y verifica si `tokenExpiresAt` caduca en menos de **5 minutos**; de ser así ejecuta `refreshAccessToken()`, re-cifra los nuevos tokens y actualiza la fila en PostgreSQL.
  - En Microsoft (`src/lib/outlook/oauth.ts`), `getValidMicrosoftAccessToken()` verifica la misma ventana de 5 minutos y renueva contra `https://login.microsoftonline.com/common/oauth2/v2.0/token`.
  - En ambos proveedores, si el endpoint responde `invalid_grant`, la cuenta se marca automáticamente con `status: "revoked"` para que el usuario vuelva a vincularla.
- **Adaptación de mensajes**:
  - **Gmail (`src/lib/gmail/service.ts`)**: utiliza el SDK `googleapis` (`gmail v1`). Para listar mensajes consulta IDs y descarga los encabezados (`From`, `To`, `Subject`, `Date`) en paralelo con `Promise.all`. Para envíos y borradores construye manualmente el mensaje MIME RFC-2822 (`multipart/alternative` y `multipart/mixed` con adjuntos en base64) y lo codifica en `base64url`.
  - **Outlook (`src/lib/outlook/service.ts`)**: consulta directamente la API REST de **Microsoft Graph v1.0** (`https://graph.microsoft.com/v1.0/me`) usando `fetch` nativo (sin SDK externo) y normaliza los correos al mismo formato `EmailMessageSummary` / `EmailMessageDetail` que Gmail.

### 4. Sincronización híbrida de calendario (`src/lib/calendar/service.ts`)
- `GET /api/calendar/events`: lee los eventos del usuario en `calendar_events` y, si existe una cuenta de Google conectada, consulta `calendar.events.list` (Google Calendar API v3) y combina ambas listas filtrando duplicados por `googleEventId`.
- `POST /api/calendar/events`: valida la entrada con `zod`; si hay cuenta Google intenta insertar el evento en Google Calendar (con `conferenceDataVersion: 1` cuando `createMeetLink` es `true`) y siempre guarda el evento en PostgreSQL.

### 5. Seguridad en profundidad
- **Headers HTTP (`src/middleware.ts`)**: inyecta `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Content-Security-Policy` (permitiendo `connect-src` solo hacia el propio origen, Google APIs y Microsoft Graph/Login) y `Strict-Transport-Security` en producción.
- **Rate limiting (`src/lib/security/rate-limiter.ts`)**: limitador por ventana deslizante en memoria por IP o por usuario:
  - Login: `5` req/min por IP (`AUTH_LOGIN`).
  - Registro: `3` req/5 min por IP (`AUTH_REGISTER`).
  - Recuperación de contraseña: `3` req/10 min por IP (`PASSWORD_RESET`).
  - Envío de correo: `15` req/min por usuario (`MAIL_SEND`).
  - API estándar: `120` req/min (`STANDARD_API`).
- **Sanitización y validación (`src/lib/security/sanitizer.ts`)**:
  - **HTML entrante**: sanitizado con `isomorphic-dompurify` con lista blanca de etiquetas/atributos y bloqueo explícito de `<script>`, `<iframe>`, `<object>`, `<embed>`, `<form>` y atributos de eventos (`onload`, `onerror`, `onclick`, etc.).
  - **Encabezados salientes**: `sanitizeEmailHeader` elimina `\r`, `\n` y caracteres de control ASCII para prevenir inyección CRLF.
  - **Adjuntos**: `validateAndSanitizeAttachment` limpia rutas (*path traversal*), limita el tamaño a 25 MB y bloquea extensiones ejecutables o de riesgo (`.exe`, `.bat`, `.cmd`, `.sh`, `.ps1`, `.vbs`, `.js`, `.msi`, `.scr`, `.pif`, `.reg`, `.dll`, `.com`, `.jar`).
- **Aislamiento de datos**: cada consulta en Prisma sobre cuentas conectadas, mensajes o eventos filtra explícitamente por `userId` de la sesión autenticada.

---

## Modelo de datos (Prisma / PostgreSQL)

Definido en [prisma/schema.prisma](prisma/schema.prisma):

| Bloque | Modelos | Propósito |
| :--- | :--- | :--- |
| **Identidad y sesiones** | `User`, `UserSettings`, `Session`, `PasswordResetToken` | Cuentas independientes, preferencias, sesiones SHA-256 y tokens de recuperación. |
| **Multi-tenant B2B** | `Tenant`, `TenantMembership` | Espacios empresariales, roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) y límites de plan. |
| **Proyectos y Apps OAuth** | `Project`, `ProviderApplication`, `ServiceConfiguration` | Proyectos por tenant, credenciales `MANAGED_MASTER` / `MANAGED_POOL` / `CUSTOM_BYO` y banderas de servicio. |
| **Buzones y agenda** | `ConnectedAccount`, `OAuthToken`, `CalendarEvent` | Cuentas Google/Microsoft cifradas, cursores de sincronización y eventos locales/remotos. |
| **Cuotas, auditoría y billing** | `QuotaAllocation`, `UsageMetric`, `ProvisioningJob`, `AuditLog`, `BillingProfile`, `Subscription` | Asignación de cuotas, métricas de consumo, trazabilidad de eventos y estructura de facturación. |

---

## Rutas principales y API

### Vistas de aplicación (`src/app/`)
- `/`: redirige a `/mail` si hay sesión activa o a `/auth/login` en caso contrario.
- `/mail`: bandeja de correo webmail multi-cuenta.
- `/calendar`: calendario híbrido con soporte de Google Meet.
- `/profile`: edición de perfil, contraseña y gestión de cuentas vinculadas.
- `/admin`: panel exclusivo de monitoreo para `SUPER_ADMIN` / `PLATFORM_ADMIN`.
- `/auth/login`, `/auth/register`, `/auth/forgot-password`, `/auth/reset-password`: flujos de autenticación.

### Endpoints API (`src/app/api/`)
- **Autenticación y perfil**: `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/profile`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`.
- **OAuth Proveedores**: `GET /api/auth/google/url`, `GET /api/auth/google/callback`, `GET /api/auth/microsoft/url`, `GET /api/auth/microsoft/callback`.
- **Cuentas vinculadas**: `GET /api/accounts`, `DELETE /api/accounts/[id]`, `POST /api/accounts/[id]/default`.
- **Correo**: `GET /api/mail/messages`, `GET|PATCH|DELETE /api/mail/messages/[id]`, `POST /api/mail/send`, `POST /api/mail/draft`, `POST /api/mail/batch`, `GET /api/mail/attachment`, `GET /api/mail/profile`.
- **Calendario**: `GET|POST /api/calendar/events`, `PATCH|DELETE /api/calendar/events/[id]`.
- **Proyectos, planes y aprovisionamiento**: `GET|POST /api/projects`, `GET|POST /api/projects/[id]/apps`, `GET|POST /api/plans`, `GET /api/provisioning/status`.
- **Administración**: `GET /api/admin/overview`, `GET|POST /api/admin/tenants`, `PUT|DELETE /api/admin/tenants/[id]`.

---

## Stack tecnológico

- **Framework**: Next.js 15.1.7 (App Router, `output: "standalone"`), React 19, TypeScript 5.7.
- **Estilos e UI**: Tailwind CSS 3.4, Lucide React.
- **Base de datos y ORM**: PostgreSQL 16 y Prisma ORM 6.3.
- **Proveedores Cloud**:
  - `googleapis` (Gmail API v1, Google Calendar API v3, OAuth2).
  - Microsoft Graph REST API v1.0 (consumida vía `fetch` nativo).
- **Seguridad y utilidades**: `node:crypto` (AES-256-GCM, HMAC-SHA256, SHA-256), `bcryptjs`, `isomorphic-dompurify`, `zod`, `nodemailer`.

---

## Estructura del proyecto

```text
correo/
├── docker-compose.yml                         # PostgreSQL 16 + contenedor web Next.js
├── Dockerfile                                 # Build multi-stage standalone (puerto 3005)
├── .env.example                               # Plantilla de variables de entorno
├── package.json                               # Scripts y dependencias principales
├── prisma/
│   └── schema.prisma                          # Esquema relacional PostgreSQL
├── scripts/
│   ├── seed-enterprise.ts                     # Registra ProviderApplication maestras desde .env
│   └── setup-saas-admin.ts                    # Promueve usuario a SUPER_ADMIN y crea tenant base
├── infrastructure/
│   └── docker/
│       └── docker-compose.enterprise.yml      # Stack opcional: PostgreSQL + Redis + Kafka/Zookeeper
├── packages/                                  # Paquetes base compartidos
│   ├── contracts/                             # Esquemas Zod compartidos
│   ├── database/                              # Cliente Prisma compartido
│   ├── providers/core/                        # Interfaces MailProviderAdapter / CalendarProviderAdapter
│   └── security/                              # Utilidades de cifrado, CSRF y sanitización
└── src/
    ├── middleware.ts                          # Protección de rutas y cabeceras HTTP de seguridad
    ├── app/
    │   ├── admin/                             # Panel Super Admin (validación de rol en servidor)
    │   ├── auth/                              # Login, registro, forgot/reset password
    │   ├── calendar/                          # Vista de calendario y Google Meet
    │   ├── mail/                              # Webmail multi-cuenta
    │   ├── profile/                           # Perfil y cuentas conectadas
    │   ├── console/                           # Redirección a /profile
    │   ├── users/, roles/, ia/                # Módulos placeholder del ecosistema
    │   └── api/                               # Route Handlers REST
    ├── components/
    │   ├── admin/                             # Dashboard cliente de administración
    │   ├── layout/                            # Layout principal (barra superior y navegación)
    │   └── mail/                              # TopBar, Sidebar, MailList, MailViewer, ComposeModal
    └── lib/
        ├── auth.ts                            # Sesiones SHA-256 y hashing bcryptjs
        ├── crypto.ts                          # AES-256-GCM y tokens
        ├── db.ts                              # Singleton de PrismaClient
        ├── email.ts                           # Envío SMTP / fallback consola
        ├── calendar/service.ts                # Integración Google Calendar API v3 y Meet
        ├── gmail/                             # OAuth2 Google y servicio MIME/Gmail v1
        ├── outlook/                           # OAuth2 Microsoft y cliente Graph v1.0
        ├── provisioning/                      # ProvisioningEngine e init-defaults
        └── security/                          # csrf.ts, rate-limiter.ts, sanitizer.ts
```

---

## Configuración de proveedores Cloud

Para vincular y operar cuentas de **Google** y **Microsoft**, es necesario registrar una aplicación OAuth 2.0 en cada consola cloud y colocar sus credenciales en `.env`.

### 1. Cómo configurar Google (Gmail, Google Calendar y Google Meet)

1. **Crear proyecto y habilitar APIs**:
   - Ingresa a [Google Cloud Console](https://console.cloud.google.com/) y crea o selecciona un proyecto.
   - Ve a **APIs y servicios > Biblioteca** y habilita:
     - **Gmail API**
     - **Google Calendar API**
2. **Completar "Desarrollo de la marca" (Branding)** *(requisito previo para publicar la app)*:
   - Ve a **Google Auth Platform > Desarrollo de la marca** (`https://console.cloud.google.com/auth/branding`).
   - Completa **Nombre de la app**, **Correo electrónico de asistencia al usuario** e **Información de contacto del desarrollador**, y haz clic en **Guardar**.
   - *(En desarrollo local puedes dejar vacíos el logotipo y los vínculos externos para evitar activar revisiones innecesarias).*
3. **Configurar "Público" (Audience) para permitir cualquier cuenta**:
   - Ve a **Google Auth Platform > Público** (`https://console.cloud.google.com/auth/audience`).
   - Confirma que **Tipo de usuario** sea **Externo** (no *Interno*).
   - Cambia el **Estado de publicación** de **Prueba** a **En producción** haciendo clic en **Publicar app**:
     - En modo **Prueba**, Google bloquea a cualquier usuario que no esté en *Usuarios de prueba* (`Error 403: access_denied`) y caduca los `refresh_token` cada **7 días**.
     - Al pasar a **En producción**, **cualquier cuenta de Google** puede iniciar sesión de inmediato. Mientras la app no haya completado la verificación oficial, los usuarios verán la advertencia *"Google no ha verificado esta app"* (deben elegir **Configuración avanzada → Ir a [tu app] (no seguro)** y **marcar las casillas de permisos de Gmail y Calendar**) y aplica un tope de **100 usuarios**.
     - Para producción pública sin advertencias ni límite de usuarios: completa la **Verificación de OAuth de Google** (dominio verificado, página de inicio, política de privacidad, términos y video demo) junto con la evaluación de seguridad **CASA Tier 2** exigida por los scopes restringidos de Gmail.
4. **Registrar permisos (Scopes) en "Acceso a datos"**:
   - Asegúrate de incluir los scopes definidos en `src/lib/gmail/oauth.ts`:
     - `https://www.googleapis.com/auth/userinfo.email`
     - `https://www.googleapis.com/auth/userinfo.profile`
     - `https://www.googleapis.com/auth/gmail.modify`
     - `https://mail.google.com/`
     - `https://www.googleapis.com/auth/calendar`
     - `https://www.googleapis.com/auth/calendar.events`
5. **Crear credenciales OAuth 2.0 (Cliente Web)**:
   - Ve a **Google Auth Platform > Clientes** (`https://console.cloud.google.com/auth/clients`) → **Crear cliente** → tipo **Aplicación web**.
   - En **Orígenes de JavaScript autorizados**, agrega:
     - `http://localhost:3005` (y tu dominio `https://tudominio.com` en producción).
   - En **URIs de redireccionamiento autorizados**, agrega:
     - `http://localhost:3005/api/auth/google/callback` (y `https://tudominio.com/api/auth/google/callback` en producción).
6. **Cargar credenciales en `.env`**:
   - Copia el **ID de cliente** en `GOOGLE_CLIENT_ID`, el **Secreto del cliente** en `GOOGLE_CLIENT_SECRET` y la URI en `GOOGLE_REDIRECT_URI`, luego reinicia el servidor.
7. **Solución rápida de errores comunes (Google)**:
   - `Error 403: access_denied`: la app sigue en **Prueba** sin ese correo en *Usuarios de prueba*, o está en **Interno**.
   - `redirect_uri_mismatch`: `GOOGLE_REDIRECT_URI` en `.env` no coincide exactamente con la URI registrada en el cliente OAuth.
   - `Permisos insuficientes` al cargar `/mail`: el usuario no marcó la casilla de acceso a Gmail en la pantalla de consentimiento.

### 2. Cómo configurar Microsoft (Outlook, Hotmail y Office 365)

1. **Registrar la aplicación (multiinquilino + cuentas personales)**:
   - Ingresa a [Microsoft Entra ID — Registros de aplicaciones](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) y selecciona **Nuevo registro**.
   - En **Tipos de cuenta admitidos**, selecciona obligatoriamente: **"Cuentas en cualquier directorio organizativo (multiinquilino) y cuentas personales de Microsoft"** (`signInAudience: AzureADandPersonalMicrosoftAccount`).
   - El proyecto se autentica contra `/common/oauth2/v2.0/...` (`src/lib/outlook/oauth.ts`); si se deja en *Solo este directorio organizativo*, rechazará cuentas `@outlook.com`, `@hotmail.com` y organizaciones externas.
2. **Configurar URI de redirección (Plataforma Web)**:
   - En la sección **URI de redirección**, selecciona plataforma **Web** y agrega:
     - `http://localhost:3005/api/auth/microsoft/callback` (y `https://tudominio.com/api/auth/microsoft/callback` en producción).
3. **Crear Secreto de cliente**:
   - Ve a **Certificados y secretos > Secretos de cliente > Nuevo secreto de cliente**.
   - Copia inmediatamente el campo **Valor (Value)** (no el *Id. de secreto*), ya que no vuelve a mostrarse después de salir de la pantalla.
4. **Configurar Permisos de API (Delegados)**:
   - Ve a **Permisos de API > Agregar un permiso > Microsoft Graph > Permisos delegados** *(no permisos de aplicación)* y agrega exactamente los scopes requeridos por `src/lib/outlook/oauth.ts`:
     - `openid`, `profile`, `email`, `offline_access`, `User.Read`, `Mail.ReadWrite`, `Mail.Send`.
5. **Cargar credenciales en `.env`**:
   - Desde **Información general**, copia el **Id. de aplicación (cliente)** en `MICROSOFT_CLIENT_ID`, pega el **Valor** del secreto en `MICROSOFT_CLIENT_SECRET`, configura `MICROSOFT_REDIRECT_URI="http://localhost:3005/api/auth/microsoft/callback"` y reinicia el servidor.
6. **Solución rápida de errores comunes (Microsoft)**:
   - `AADSTS50194` o rechazo de cuentas personales: en **Autenticación / Manifiesto**, cambia `signInAudience` a `AzureADandPersonalMicrosoftAccount`.
   - `AADSTS7000215` (*Invalid client secret*): se copió el *Id. de secreto* en lugar del **Valor** del secreto.
   - `AADSTS50011`: `MICROSOFT_REDIRECT_URI` en `.env` no coincide exactamente con la URI registrada en Azure.

---

## Variables de entorno (`.env`)

Copia la plantilla y completa tus credenciales:

```bash
cp .env.example .env
```

```env
# Base de Datos PostgreSQL 16
DATABASE_URL="postgresql://db_user:db_password@localhost:5433/mail_db?schema=public"
POSTGRES_DB="mail_db"
POSTGRES_USER="db_user"
POSTGRES_PASSWORD="db_password"
DB_PORT="5433"

# Aplicación
PORT="3005"
NEXTAUTH_URL="http://localhost:3005"
NEXT_PUBLIC_APP_URL="http://localhost:3005"

# Claves criptográficas (32 bytes = 64 caracteres hex)
APP_SECRET="replace-with-a-64-character-hex-string"
ENCRYPTION_KEY="replace-with-a-64-character-hex-string"

# Google Cloud OAuth 2.0
GOOGLE_CLIENT_ID="your-google-client-id.apps.googleusercontent.com"
GOOGLE_CLIENT_SECRET="your-google-client-secret"
GOOGLE_REDIRECT_URI="http://localhost:3005/api/auth/google/callback"

# Microsoft Entra ID (Graph API)
MICROSOFT_CLIENT_ID="your-microsoft-app-client-id"
MICROSOFT_CLIENT_SECRET="your-microsoft-app-client-secret"
MICROSOFT_REDIRECT_URI="http://localhost:3005/api/auth/microsoft/callback"

# Servidor SMTP (Opcional - recuperación de contraseña)
SMTP_HOST="localhost"
SMTP_PORT="1025"
SMTP_USER=""
SMTP_PASS=""
SMTP_FROM="soporte@tudominio.com"
```

Genera claves seguras de 256 bits con:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Instalación y ejecución

### Opción A: Desarrollo local
1. **Instalar dependencias**:
   ```bash
   npm install
   ```
2. **Levantar PostgreSQL**:
   ```bash
   docker compose up -d db
   ```
3. **Sincronizar el esquema de Prisma**:
   ```bash
   npm run prisma:push
   ```
4. *(Opcional)* **Inicializar apps maestras o Super Admin**:
   - `scripts/seed-enterprise.ts` registra en base de datos las `ProviderApplication` maestras definidas en `.env`.
   - `scripts/setup-saas-admin.ts` promueve un usuario a `SUPER_ADMIN` y lo vincula a un tenant inicial.
5. **Iniciar el servidor de desarrollo** (puerto `3005`):
   ```bash
   npm run dev
   ```
6. **Accesos**:
   - Webmail: `http://localhost:3005/mail`
   - Calendario: `http://localhost:3005/calendar`
   - Panel Super Admin: `http://localhost:3005/admin`

### Opción B: Despliegue con Docker Compose
Levanta PostgreSQL y la aplicación Next.js compilada en modo `standalone` (el contenedor ejecuta `npx prisma db push && node server.js` en el puerto `3005`):

```bash
docker compose up -d --build
```

> **Nota**: si vas a usar la integración de Outlook dentro del contenedor `web` de `docker-compose.yml`, agrega también `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` y `MICROSOFT_REDIRECT_URI` en su bloque `environment`.

### Opción C: Infraestructura Enterprise base (opcional)
Para entornos que requieran servicios de mensajería y caché distribuidos (PostgreSQL 16, Redis 7, Apache Kafka y Zookeeper), está disponible el archivo [docker-compose.enterprise.yml](infrastructure/docker/docker-compose.enterprise.yml):

```bash
docker compose -f infrastructure/docker/docker-compose.enterprise.yml up -d
```
