import { createUser, checkCredentials, hashPassword } from './auth.js';
import { get, run } from './db.js';

const [email, password] = [process.argv[2], process.argv[3] || process.env.ADMIN_PASSWORD];
try {
  const address = checkCredentials(email, password);
  const existing = get('SELECT id FROM users WHERE email=?', address);
  if (existing) run(`UPDATE users SET role='admin', blocked=0, pass=? WHERE id=?`, await hashPassword(password), existing.id);
  else await createUser(address, password, 'admin');
  console.log(`Administrator ready: ${address}`);
} catch (e) {
  console.error(`${e.message}\nUsage: npm run admin -- you@example.com "a-strong-password"`);
  process.exit(1);
}
