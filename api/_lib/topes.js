/* Topes de pedidos para lo que manda mails (acceso y alta de cuenta):
   5 por email y 20 por IP cada 15 minutos. Frena el envío masivo de mails. */
import { createHash } from 'node:crypto';
import { kvIncrBy } from './kv.js';

export const TOPES = { email: 5, ip: 20, ventana: 15 * 60 };

const ipDe = req => {
  const h = req.headers || {};
  return String(h['x-vercel-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
};
const huella = s => createHash('sha256').update('orbit-tope:' + s).digest('hex').slice(0, 20);

export async function demasiados(req, que, email) {
  const tramo = Math.floor(Date.now() / (TOPES.ventana * 1000));
  const [porMail, porIp] = await Promise.all([
    kvIncrBy(`orbit:tope:${que}:m:${huella(email)}:${tramo}`, 1, TOPES.ventana),
    kvIncrBy(`orbit:tope:${que}:i:${huella(ipDe(req))}:${tramo}`, 1, TOPES.ventana),
  ]);
  return porMail > TOPES.email || porIp > TOPES.ip;
}
