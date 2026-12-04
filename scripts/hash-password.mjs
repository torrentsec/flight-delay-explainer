// Prints a PBKDF2 hash for AUTH_PASSWORD_HASH. The password is read from stdin, never from argv.
//   node scripts/hash-password.mjs | npx wrangler secret put AUTH_PASSWORD_HASH
import { createInterface } from 'node:readline';
import { pbkdf2Sync, randomBytes } from 'node:crypto';

const iterations = 100_000; // the most Workers' PBKDF2 allows
const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY });
if (process.stdin.isTTY) {
  process.stderr.write('Password: ');
  rl._writeToOutput = () => {}; // don't echo the password
}
rl.once('line', (password) => {
  rl.close();
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  process.stdout.write(`pbkdf2-sha256:${iterations}:${salt.toString('base64')}:${hash.toString('base64')}\n`);
});
