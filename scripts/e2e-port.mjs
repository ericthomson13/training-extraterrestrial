// Shared by the Playwright configs: read a port from an env var, with validation.
export function portFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number between 1 and 65535, got "${raw}"`);
  }
  return port;
}

// Locally, reusing a server that is already on the port must be an explicit opt-in.
export const reuseServer = process.env.E2E_REUSE_SERVER === "1";
