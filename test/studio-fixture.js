import { randomBytes } from 'node:crypto';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { passwordHash } from '../app/auth.js';
import { studio } from '../app/server.js';

export async function serve({ ai } = {}) {
  const operator = randomBytes(24).toString('base64url');
  const viewer = randomBytes(24).toString('base64url');
  const port = randomInt(35000,55000);
  const origin = `http://127.0.0.1:${port}`;
  const server = studio({port,operatorHash:await passwordHash(operator),viewerHash:await passwordHash(viewer),ai});
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return { server,origin,operator,viewer, close:() => new Promise(resolve => server.close(resolve)) };
}

export async function request(origin,path,{data,cookie,headers = {},signal} = {}) {
  const options = {headers:{...headers},signal:signal ?? AbortSignal.timeout(10000)};
  if (cookie) options.headers.Cookie = cookie;
  if (data !== undefined) {
    options.method = 'POST';
    options.headers = {Origin:origin,'Content-Type':'application/json',...options.headers};
    options.body = JSON.stringify(data);
  }
  const response = await fetch(`${origin}/api/${path}`,options);
  return { status:response.status, cookie:response.headers.get('set-cookie')?.split(';')[0], body:await response.json() };
}

export const tablePath = (name,params = {}) => `table?${new URLSearchParams({name,...params})}`;
