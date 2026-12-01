// Fails fast, before the slow e2e build, when a port the e2e server needs is already taken.
// Probes both loopback and all interfaces, since a listener on one does not always block a bind on the other.
// Usage: node scripts/assert-port-free.mjs <port> <ENV_VAR_NAME>
import { createServer } from "node:net";

const [port, envName] = [Number(process.argv[2]), process.argv[3]];

const probe = (host) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, host, () => server.close(() => resolve()));
  });

try {
  await probe("127.0.0.1");
  await probe(undefined);
} catch (error) {
  console.error(`e2e: port ${port} is already in use (${error.code}). Free it, or pick another with ${envName}=<port>.`);
  process.exit(1);
}
