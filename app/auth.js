import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Problem } from './catalog.js';

const derive = promisify(scrypt);
const work = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const ttl = 8 * 60 * 60 * 1000;
const cookie = 'techhealth_session';
const failureMessage = 'Invalid username or password.';

export async function passwordHash(password) {
  if (typeof password !== 'string' || Buffer.byteLength(password) < 14 || Buffer.byteLength(password) > 128) {
    throw new Problem(400,'The Studio password must be 14–128 bytes.');
  }
  const salt = randomBytes(16);
  const digest = await derive(password,salt,32,work);
  return `scrypt:${salt.toString('hex')}:${digest.toString('hex')}`;
}

export function localAuth(operator, viewer, now = Date.now) {
  const parse = hash => {
    const match = /^scrypt:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(hash ?? '');
    if (!match) throw new Error('Generate valid TH_OPERATOR_HASH and optional TH_VIEWER_HASH before starting.');
    return { salt:Buffer.from(match[1],'hex'), hash:Buffer.from(match[2],'hex') };
  };
  const accounts = new Map([['operator',parse(operator)]]);
  if (viewer) accounts.set('viewer',parse(viewer));
  const sessions = new Map();
  const fake = { salt:randomBytes(16), hash:randomBytes(32) };
  let windowEnd = 0;
  let attempts = 0;
  let busy = false;

  function get(req) {
    const token = (req.headers.cookie ?? '').split(';').map(part => part.trim())
      .find(part => part.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
    const session = sessions.get(token);
    if (session && now() >= session.expires) sessions.delete(token);
    const live = sessions.get(token);
    return { token, role:live?.role, state:live?.state };
  }

  return {
    get,
    logout(req) {
      sessions.delete(get(req).token);
      return `${cookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
    },
    async login(req,{username,password}) {
      const time = now();
      if (time >= windowEnd) {
        attempts = 0;
        windowEnd = time + 60000;
      }
      if (busy || attempts >= 6) throw new Problem(429,'Too many sign-in attempts. Try again after one minute.');
      attempts++;
      if (typeof username !== 'string' || username.length > 40 || typeof password !== 'string' ||
          Buffer.byteLength(password) > 128 || !password) throw new Problem(401,failureMessage);
      const account = accounts.get(username);
      const { salt,hash } = account ?? fake;
      busy = true;
      let digest;
      try { digest = await derive(password,salt,32,work); }
      finally { busy = false; }
      if (!timingSafeEqual(digest,hash) || !account) throw new Problem(401,failureMessage);
      attempts = 0;
      sessions.delete(get(req).token);
      for (const [id,session] of sessions) if (session.expires <= time) sessions.delete(id);
      if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token,{ role:username, expires:time + ttl, state:{} });
      return { role:username, header:`${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ttl / 1000}` };
    },
  };
}
