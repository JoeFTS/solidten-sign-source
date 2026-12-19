/**
 * Solid Ten Sign: scoped tokens for automation agents.
 *
 * An agent token works only on the agent endpoint (`/api/mcp`). It never works on the
 * REST API or in the app. Agents prepare documents; a person reviews, sends and signs.
 */
export const AGENT_TOKEN_PREFIX = 'agt_';

/** `read`: list and status. `draft`: create and edit drafts. `remind` and `cancel`: opt-in. */
export const AGENT_SCOPES = ['read', 'draft', 'remind', 'cancel'] as const;

export type AgentScope = (typeof AGENT_SCOPES)[number];

/** A new token gets these scopes. The owner turns the others on per token. */
export const DEFAULT_AGENT_SCOPES: readonly AgentScope[] = ['read', 'draft'];

export const isAgentScope = (value: unknown): value is AgentScope =>
  typeof value === 'string' && (AGENT_SCOPES as readonly string[]).includes(value);

/** Keeps known scopes only, once each, in the fixed order. */
export const normalizeAgentScopes = (values: readonly unknown[]): AgentScope[] =>
  AGENT_SCOPES.filter((scope) => values.includes(scope));
