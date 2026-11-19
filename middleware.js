// Vercel Routing Middleware: site-wide password gate (see lib/gate.js).
// Disabled when SITE_PASSWORD_HASH is unset. Returning undefined lets the request continue.
import { gate } from './lib/gate.js';

export default async function middleware(request) {
  const res = await gate(request, {
    SITE_PASSWORD_HASH: process.env.SITE_PASSWORD_HASH,
    SITE_GATE_SALT: process.env.SITE_GATE_SALT,
    PIT_SECRET: process.env.PIT_SECRET,
  });
  return res ?? undefined;
}
