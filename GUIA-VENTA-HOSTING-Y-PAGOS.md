# Guía para Publicar con Dominio Propio, Hosting y Cobrar Suscripciones

Esta guía está pensada para cuando quieras pasar el sistema de **uso interno en tu taller** a **venderlo como servicio mensual por internet** a otros talleres mecánicos.

---

## 1. Elegir Hosting profesional (Gratis para empezar)

Aunque GitHub Pages funciona bien para empezar, para venderlo comercialmente conviene usar un hosting con CDN rápido, SSL automático y conexión simple a dominios propios:

- **Opción A — Firebase Hosting (mismo proyecto `AppTalleres` que ya creaste):**
  - Todo queda bajo Google Firebase (Hosting + Base de datos + Usuarios).
  - Plan gratuito (*Spark*) incluye SSL gratis y dominio `.web.app` / `.firebaseapp.com`, y permite conectar tu dominio propio sin costo extra.
- **Opción B — Cloudflare Pages (`pages.cloudflare.com`):**
  - Conectás directo tu repositorio de GitHub (`KalvinnKleinn/AppTalleres`).
  - Cada `git push` actualiza la web en segundos con tráfico ilimitado gratis.

---

## 2. Comprar y conectar tu Dominio propio (ej. `mitallersaas.com.ar`)

1. **Dónde registrar el dominio:**
   - **`.com.ar`** (económico en pesos argentinos): en **NIC Argentina** (`nic.ar`) usando tu CUIT y Clave Fiscal.
   - **`.com`**: en **Cloudflare Registrar** o **Namecheap** (aprox. USD 10–12 por año).
2. **Cómo conectarlo al hosting:**
   - En **Firebase Hosting** (*Hosting → Agregar dominio personalizado*) o en **Cloudflare Pages** (*Custom domains*), escribís tu dominio.
   - La plataforma te muestra 2 registros DNS (tipo `A` o `CNAME`) que pegás en el panel de tu dominio. En pocos minutos queda funcionando con candadito HTTPS (`https://tu-dominio.com.ar`).

---

## 3. Seguridad obligatoria antes de venderlo a otros talleres

Tu base de Firebase empezó en **Modo de prueba** (dura 30 días). Antes de vender suscripciones:
1. En **Firebase Console → Authentication → Comenzar**, activá el proveedor **Correo electrónico / Contraseña**.
2. En **Configuración del proyecto (⚙️)** copiá tu **Clave de API web (`AIzaSy...`)** y pegala en la app dentro de **⚙️ Ajustes → Firebase Web API Key** (o dejala preconfigurada en `app.js`).
3. En **Realtime Database → Reglas**, reemplazá las reglas abiertas por reglas que exijan usuario autenticado y aíslen cada taller para que un taller nunca pueda leer los autos de otro.

---

## 4. Cobrar suscripción mensual automática (Mercado Pago / Billetera Virtual)

En Argentina, la forma más directa de cobrar todos los meses en automático (con dinero en cuenta de Mercado Pago, débito o crédito) es con **Planes de Suscripción (`preapproval`)**:

### Opción rápida (sin programar servidor al inicio):
1. Entrá a tu cuenta de **Mercado Pago → Cobrar → Suscripciones → Crear plan**.
2. Definí el precio mensual (ej. Plan Simple y Plan Pro), frecuencia **Cada 1 mes**, y copiá el **Link de pago / suscripción**.
3. Pegá ese link en tu app dentro de **⚙️ Ajustes → Link de Suscripción Mercado Pago**.
   - Cuando un cliente toque **Activar Pro con Mercado Pago**, se abre el checkout mensual de Mercado Pago.

### Opción 100% automática (cuando tengas varios clientes):
- Desplegá el archivo `backend-ejemplo/mercadopago-webhook.js` en **Cloudflare Workers** (gratis) cargando tu `MP_ACCESS_TOKEN` privado como variable secreta.
- Configurá la URL del Worker como **Webhook** en el panel de desarrolladores de Mercado Pago (`mercadopago.com.ar/developers`).
- Cada vez que Mercado Pago cobre la cuota mensual (o si el cliente cancela/rebota el pago), el Worker actualiza automáticamente el plan del taller en Firebase sin intervención manual.
