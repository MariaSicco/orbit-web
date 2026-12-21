/* Crear cuenta con email y contraseña.
   Seguridad: NO abre sesión. Guarda el alta pendiente y manda un enlace al email;
   la cuenta se crea recién cuando la dueña del email lo abre (api/auth/verify.js).
   Si el email ya tiene algo (cuenta, compras o Mimitos) no se guarda ninguna contraseña:
   se manda un enlace de acceso común. La respuesta es siempre la misma, así no
   se revela qué emails están registrados. */
import { isEmail, cleanEmail, readBody, hashPassword, passwordProblem, hasSecret, newToken } from '../_lib/auth.js';
import { getUser } from '../_lib/users.js';
import { kvGet, kvSet, getPurchases } from '../_lib/kv.js';
import { sendEmail, emailReady, layout, it } from '../_lib/email.js';
import { siteUrl } from '../_lib/catalog.js';
import { demasiados } from '../_lib/topes.js';

export async function emailConAlgo(email) {
  const [user, compras, mascotas] = await Promise.all([
    getUser(email), getPurchases(email), kvGet(`orbit:pets:${email}`),
  ]);
  return Boolean(user || (compras && compras.length) || mascotas);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (!hasSecret()) return res.status(503).json({ error: 'not_configured' });
  if (!emailReady()) return res.status(503).json({ error: 'email_not_configured' });
  const body = await readBody(req);
  const email = cleanEmail(body.email).toLowerCase();
  const { password, name, news } = body;
  if (!isEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  const pw = passwordProblem(password);
  if (pw) return res.status(400).json({ error: 'weak_password', reason: pw });
  if (await demasiados(req, 'alta', email)) return res.status(429).json({ error: 'too_many_attempts' });

  const yaExiste = await emailConAlgo(email);
  const token = newToken();
  const nombre = typeof name === 'string' ? name.slice(0, 80) : '';
  await kvSet(`orbit:magic:${token}`, yaExiste
    ? { email, reset: false }
    : { email, reset: false, alta: { name: nombre, hash: hashPassword(password), news: news === true } }, 60 * 60);
  const link = `${siteUrl(req)}/api/auth/verify?token=${token}`;
  const hola = nombre.trim() ? `Hola, ${nombre.trim().split(/\s+/)[0]}. ` : '';

  try {
    await sendEmail({
      to: email,
      subject: yaExiste ? 'Ya tenés cuenta en Orbit' : 'Confirmá tu cuenta de Orbit',
      text: yaExiste
        ? `Alguien intentó crear una cuenta con este email, pero ya tenés una. Si fuiste vos, entrá con este enlace:\n${link}\n\nVence en 1 hora. Si no fuiste vos, ignorá este email: no cambió nada.`
        : `${hola}Para terminar de crear tu cuenta, abrí este enlace:\n${link}\n\nVence en 1 hora. Si no fuiste vos, ignorá este email y no se crea nada.`,
      html: layout({
        accent: 'acid',
        preheader: yaExiste ? 'Ya tenés cuenta: entrá con este enlace.' : 'Un paso más: confirmá tu email.',
        eyebrow: 'OB—000 · Cuenta',
        title: yaExiste ? `Ya tenés<br>${it('cuenta.', '#D9FF45')}` : `Confirmá<br>tu ${it('email.', '#D9FF45')}`,
        body: yaExiste
          ? '<p style="margin:0 0 14px">Alguien intentó crear una cuenta con este email, pero ya tenés una.</p><p style="margin:0">Si fuiste vos, entrá con el botón. Si no, ignorá este email: no cambió nada.</p>'
          : `<p style="margin:0 0 14px">${hola.replace(/[<>&"]/g, '')}Tocá el botón para terminar de crear tu cuenta.</p><p style="margin:0">El enlace vence en 1 hora. Si no fuiste vos, ignorá este email y no se crea nada.</p>`,
        cta: yaExiste ? 'Entrar a mi cuenta →' : 'Confirmar mi cuenta →',
        ctaUrl: link, sign: false,
      }),
    });
  } catch (e) {
    return res.status(502).json({ error: 'email_error' });
  }
  res.status(200).json({ ok: true, confirm: true });
}
