/**
 * Ejemplo listo para desplegar en Cloudflare Workers (gratis hasta 100.000 peticiones/día)
 * o adaptar a Vercel / Firebase Cloud Functions.
 *
 * Variables de entorno secretas requeridas en tu host (NUNCA las pongas en el frontend):
 * - MP_ACCESS_TOKEN : Tu Access Token de Producción de Mercado Pago
 * - FIREBASE_DB_URL : Ej. https://apptalleres-6ed6e-default-rtdb.firebaseio.com
 * - FIREBASE_SECRET : Token/secret de servicio si protegés las reglas de escritura
 * - APP_PUBLIC_URL  : Ej. https://tutallersaas.com.ar
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // CORS básico para permitir llamadas desde tu dominio web
    const corsHeaders = {
      'Access-Control-Allow-Origin': env.APP_PUBLIC_URL || '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // 1) Crear suscripción mensual automática (preapproval) para un taller
    if (url.pathname === '/crear-suscripcion' && request.method === 'POST') {
      const { tallerSala, emailPagador, plan = 'pro', montoARS = 15000 } = await request.json();

      const mpRes = await fetch('https://api.mercadopago.com/preapproval', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.MP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          reason: `Suscripción Mensual Taller (${plan.toUpperCase()})`,
          external_reference: `${tallerSala}:${plan}`,
          payer_email: emailPagador,
          auto_recurring: {
            frequency: 1,
            frequency_type: 'months',
            transaction_amount: Number(montoARS),
            currency_id: 'ARS',
          },
          back_url: `${env.APP_PUBLIC_URL}/?mp_status=approved`,
        }),
      });

      const data = await mpRes.json();
      return new Response(JSON.stringify({ checkoutUrl: data.init_point, id: data.id }), {
        status: mpRes.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 2) Webhook de Mercado Pago: se dispara cuando se aprueba, cobra o pausa cada mes
    if (url.pathname === '/webhook-mercadopago' && request.method === 'POST') {
      const body = await request.json();
      const preapprovalId = body?.data?.id;

      if (body?.type === 'subscription_preapproval' && preapprovalId) {
        const check = await fetch(`https://api.mercadopago.com/preapproval/${preapprovalId}`, {
          headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` },
        });
        const sub = await check.json();
        const [tallerSala, plan] = String(sub.external_reference || '').split(':');

        if (tallerSala) {
          const activo = sub.status === 'authorized';
          const patchPayload = {
            plan: activo ? (plan || 'pro') : 'simple',
            modo: activo ? (plan || 'pro') : 'simple',
            suscripcionEstado: activo
              ? `Suscripción ${(plan || 'pro').toUpperCase()} activa (Mercado Pago)`
              : `Suscripción ${sub.status || 'pausada'}`,
          };

          const authParam = env.FIREBASE_SECRET ? `?auth=${encodeURIComponent(env.FIREBASE_SECRET)}` : '';
          await fetch(`${env.FIREBASE_DB_URL}/talleres/${encodeURIComponent(tallerSala)}/config.json${authParam}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchPayload),
          });
        }
      }

      return new Response('OK', { status: 200 });
    }

    return new Response('Endpoint no encontrado', { status: 404 });
  },
};
