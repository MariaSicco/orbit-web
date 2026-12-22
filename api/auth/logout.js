import { clearSessionCookie, readSession, revokeAllSessions, setSessionCookie } from '../_lib/auth.js';

/* POST /api/auth/logout          → cierra la sesión de este dispositivo.
   POST /api/auth/logout?todos=1  → corta las sesiones de la cuenta en TODOS los dispositivos
                                    y deja abierta solo esta, con una sesión nueva. */
export default async function handler(req, res) {
  if (req.query?.todos) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
    const s = await readSession(req);
    if (!s) return res.status(401).json({ error: 'unauthorized' });
    try { await revokeAllSessions(s.email); }
    catch { return res.status(503).json({ error: 'sin_base' }); }
    const hint = (req.headers.cookie || '').split(';').map(c => c.trim()).find(c => c.startsWith('orbit_user='))?.slice(11) || '';
    let nombre = ''; try { nombre = decodeURIComponent(hint); } catch {}
    setSessionCookie(res, s.email, nombre === '1' ? '' : nombre);
    return res.status(200).json({ ok: true, todos: true });
  }
  clearSessionCookie(res);
  res.status(200).json({ ok: true });
}
