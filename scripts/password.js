import { passwordHash } from '../app/auth.js';

if (process.stdin.isTTY) {
  console.error('Pipe the password on stdin from a silent prompt. The command prints only its hash.');
  process.exitCode = 1;
} else {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 130) throw new Error('Password input is too long.');
      chunks.push(chunk);
    }
    console.log(await passwordHash(Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'')));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
