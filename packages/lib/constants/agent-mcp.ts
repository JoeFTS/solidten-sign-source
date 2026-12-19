import { env } from '../utils/env';

/**
 * Solid Ten Sign: switches of the agent endpoint (`/api/mcp`).
 *
 * The endpoint is off unless `NEXT_PRIVATE_ST_AGENT_MCP_ENABLED` is "true".
 */
export const IS_AGENT_MCP_ENABLED = () => env('NEXT_PRIVATE_ST_AGENT_MCP_ENABLED') === 'true';

/**
 * When "true", a request is served only if its TLS key exchange used a post-quantum group.
 * The reverse proxy reports the group of the connection in `X-ST-TLS-Group` (nginx: `$ssl_curve`).
 * The proxy must always set the header itself, so a caller cannot supply its own value.
 */
export const IS_AGENT_MCP_PQ_TLS_REQUIRED = () => env('NEXT_PRIVATE_ST_AGENT_MCP_REQUIRE_PQ_TLS') === 'true';

export const AGENT_MCP_TLS_GROUP_HEADER = 'x-st-tls-group';

/**
 * True for a key exchange group that holds against a quantum computer: ML-KEM alone, or a
 * hybrid of a classical curve and ML-KEM (X25519MLKEM768, SecP256r1MLKEM768, SecP384r1MLKEM1024).
 * A classical group (X25519, prime256v1, ...) or a missing value is false.
 */
export const isPostQuantumTlsGroup = (group: string | null | undefined): boolean =>
  /^(x25519|secp256r1|secp384r1)?_?mlkem(512|768|1024)$/i.test((group ?? '').trim());

/** How the agent endpoint names itself to a client (`serverInfo`). */
export const AGENT_MCP_SERVER_NAME = 'solid-ten-sign';
export const AGENT_MCP_SERVER_TITLE = 'Solid Ten Sign';
export const AGENT_MCP_SERVER_VERSION = '1.0.0';
