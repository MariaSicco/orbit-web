/* Diagnóstico: qué falta configurar. No expone ninguna clave.
   Solo para administradoras: muestra cómo está armado el sistema por dentro. */
import { requireAdmin } from './_lib/admin.js';
import { hasKV } from './_lib/kv.js';
import { hasSecret } from './_lib/auth.js';
import { getCatalog } from './_lib/catalog.js';
import { blobReady, signedPut, signedGet, newPath, borrarPrueba } from './_lib/blob.js';
import { paypalBase, paypalToken } from './_lib/paypal.js';
import { layout } from './_lib/email.js';
import { createHash } from 'node:crypto';
import { FROM } from './_lib/email.js';
export default async function handler(req, res) {
  if (!(await requireAdmin(req, res))) return;
  let CAT = {};
  try { CAT = await getCatalog(); } catch {}
  /* con ?check=blob hacemos el recorrido completo: firmar, subir, leer y borrar */
  let archivosProbado = null;
  if (req.query?.check === 'blob' && blobReady()) {
    const ruta = newPath('prueba', 'prueba.txt');
    try {
      /* subimos bytes binarios de verdad y comparamos el resultado byte a byte */
      const bytes = new Uint8Array(64 * 1024);
      for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
      const hash = b => createHash('sha256').update(b).digest('hex').slice(0, 16);
      const url = await signedPut(ruta, { maxBytes: 1024 * 1024, minutes: 2 });
      const put = await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/zip' }, body: bytes });
      if (!put.ok) throw new Error(`subida ${put.status} ${(await put.text()).slice(0, 120)}`);
      /* la misma URL firmada, usada dos veces seguidas: así sabemos si
         se gasta en el primer uso, que es lo que rompía la descarga */
      const urlGet = await signedGet(ruta, { minutes: 2 });
      const uno = await fetch(urlGet);
      const vuelta = new Uint8Array(await uno.arrayBuffer());
      const dos = await fetch(urlGet);
      const vuelta2 = new Uint8Array(await dos.arrayBuffer());
      await borrarPrueba(ruta);
      archivosProbado = {
        subidos: bytes.length,
        primerUso: { estado: uno.status, bytes: vuelta.length, iguales: hash(bytes) === hash(vuelta), tipo: uno.headers.get('content-type') },
        segundoUso: { estado: dos.status, bytes: vuelta2.length, iguales: hash(bytes) === hash(vuelta2) },
      };
    } catch (e) {
      archivosProbado = String(e).slice(0, 200);
      await borrarPrueba(ruta);
    }
  }
  /* con ?check=mp decimos si el token de Mercado Pago es de prueba o de
     producción, y a qué cuenta pertenece. Nunca devolvemos el token. */
  let mp = null;
  const mpToken = process.env.MP_ACCESS_TOKEN || '';
  if (req.query?.check === 'mp' && mpToken) {
    mp = { modo: mpToken.startsWith('TEST-') ? 'prueba' : 'produccion' };
    try {
      const r = await fetch('https://api.mercadopago.com/users/me', { headers: { Authorization: `Bearer ${mpToken}` } });
      const u = await r.json();
      if (r.ok) {
        mp.cuenta = u.nickname || null;
        mp.pais = u.site_id || null;
        mp.email = u.email || null;
        mp.esUsuarioDePrueba = String(u.nickname || '').toUpperCase().startsWith('TEST');
      } else {
        mp.error = `${r.status} ${String(u.message || '').slice(0, 120)}`;
      }
    } catch (e) { mp.error = String(e).slice(0, 120); }
  }

  /* con ?check=brevo miramos el plan y los remitentes dados de alta.
     Nunca devolvemos la clave. */
  let brevo = null;
  if (req.query?.check === 'brevo' && process.env.BREVO_API_KEY) {
    const pedir = async ruta => {
      const r = await fetch(`https://api.brevo.com/v3/${ruta}`, { headers: { 'api-key': process.env.BREVO_API_KEY, accept: 'application/json' } });
      return r.ok ? r.json() : { error: `${r.status}` };
    };
    try {
      const [cuenta, remitentes, bloqueados] = await Promise.all([
        pedir('account'), pedir('senders'), pedir('smtp/blockedContacts?limit=50'),
      ]);
      brevo = {
        empresa: cuenta?.companyName || null,
        plan: (cuenta?.plan || []).map(p => `${p.type}${p.credits != null ? ` (${p.credits})` : ''}`),
        remitentes: (remitentes?.senders || []).map(x => ({ nombre: x.name, email: x.email, activo: x.active })),
        bloqueadosTransaccionales: (bloqueados?.contacts || []).map(c => ({ email: c.email, motivo: c.reason?.code || null })),
      };
    } catch (e) { brevo = { error: String(e).slice(0, 160) }; }
  }

  /* con ?check=paypal probamos que las credenciales entren y que el webhook
     registrado sea el que tenemos configurado. Nunca devolvemos el secreto. */
  let pp = null;
  if (req.query?.check === 'paypal' && process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_SECRET) {
    pp = { entorno: process.env.PAYPAL_ENV === 'live' ? 'produccion' : 'prueba (sandbox)' };
    try {
      const token = await paypalToken();
      pp.credenciales = 'ok';
      const r = await fetch(`${paypalBase()}/v1/notifications/webhooks`, { headers: { Authorization: `Bearer ${token}` } });
      const d = await r.json();
      if (r.ok) {
        const mios = (d.webhooks || []).map(w => ({ id: w.id, url: w.url, eventos: (w.event_types || []).map(e => e.name) }));
        pp.webhooks = mios;
        const esperado = process.env.PAYPAL_WEBHOOK_ID;
        const elegido = mios.find(w => w.id === esperado);
        pp.webhookConfigurado = !esperado ? 'falta PAYPAL_WEBHOOK_ID'
          : !elegido ? 'el id cargado no figura en esta cuenta'
          : elegido.eventos.includes('PAYMENT.CAPTURE.COMPLETED') || elegido.eventos.includes('*') ? 'ok'
          : 'le falta el evento PAYMENT.CAPTURE.COMPLETED';
      } else pp.webhooks = { error: `${r.status}` };
      /* con &captura=<id> miramos un cobro puntual: si trae el número de
         pedido, el problema no está en lo que manda PayPal */
      if (req.query?.captura) {
        const c = await fetch(`${paypalBase()}/v2/payments/captures/${String(req.query.captura).slice(0, 40)}`, { headers: { Authorization: `Bearer ${token}` } });
        const cd = await c.json();
        pp.captura = c.ok
          ? { estado: cd.status, monto: cd.amount?.value, moneda: cd.amount?.currency_code, custom_id: cd.custom_id || null, invoice_id: cd.invoice_id || null, fecha: cd.create_time }
          : { error: `${c.status} ${String(cd.name || '').slice(0, 60)}` };
      }
    } catch (e) { pp.credenciales = 'fallaron: ' + String(e).slice(0, 120); }
  }

  res.status(200).json({
    session: hasSecret(), database: hasKV,
    mercadopago: Boolean(process.env.MP_ACCESS_TOKEN),
    ...(mp ? { mp } : {}),
    paypal: Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_SECRET),
    paypalEnv: process.env.PAYPAL_ENV || 'sandbox',
    paypalWebhook: Boolean(process.env.PAYPAL_WEBHOOK_ID),
    ...(pp ? { pp } : {}),
    email: Boolean(process.env.BREVO_API_KEY || process.env.RESEND_API_KEY),
    emailVia: process.env.BREVO_API_KEY ? 'brevo' : (process.env.RESEND_API_KEY ? 'resend' : null),
    emailTema: layout({}).includes('bgcolor="#0D0D0E"') ? 'oscuro' : 'claro',
    ...(brevo ? { brevo } : {}),
    emailFrom: FROM(),
    listas: { clientes: Boolean(process.env.BREVO_LIST_CLIENTES), newsletter: Boolean(process.env.BREVO_LIST_NEWSLETTER) },
    admin: Boolean(process.env.ADMIN_EMAILS),
    archivos: blobReady(),
    ...(archivosProbado ? { archivosProbado } : {}),
    files: Object.fromEntries(Object.entries(CAT).map(([id, p]) => [id, p.file ? p.fileFrom : false])),
  });
}
