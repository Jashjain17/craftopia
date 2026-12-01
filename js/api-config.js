// Production checkout uses the deployed Worker. Only local development talks to
// `wrangler dev` on port 8787; production visitors never hit localhost.
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);
const isLocalhost =
  typeof window !== "undefined" && LOCAL_HOSTNAMES.has(window.location.hostname);

export const IS_LOCAL_PREVIEW = isLocalhost;

export const API_BASE_URL = isLocalhost
  ? "http://localhost:8787"
  : "https://craftopia-api.gangwaljash17.workers.dev";
