/**
 * Solid Ten Sign: which agent, if any, runs the current request.
 *
 * `createDocumentAuditLogData` is in a file that the browser also loads, so it cannot import
 * Node's AsyncLocalStorage. The server registers a reader here (`server-only/agent-token/
 * agent-context.ts`); in the browser, and outside an agent request, the answer is null.
 */
export type AgentAuditInfo = {
  agentTokenId: number;
  agentName: string;
};

let reader: (() => AgentAuditInfo | null) | null = null;

export const setAgentAuditReader = (next: () => AgentAuditInfo | null) => {
  reader = next;
};

export const readAgentAuditInfo = (): AgentAuditInfo | null => reader?.() ?? null;
