import { AsyncLocalStorage } from 'node:async_hooks';

import { type AgentAuditInfo, setAgentAuditReader } from '../../universal/agent-audit-context';

/**
 * Solid Ten Sign: the agent of the current request.
 *
 * The agent endpoint runs each request inside `runAsAgent`. Every audit log row written during
 * that request then carries the agent's name and token id (`createDocumentAuditLogData`).
 */
const storage = new AsyncLocalStorage<AgentAuditInfo>();

setAgentAuditReader(() => storage.getStore() ?? null);

export const runAsAgent = async <T>(agent: AgentAuditInfo, fn: () => Promise<T>): Promise<T> =>
  await storage.run({ agentTokenId: agent.agentTokenId, agentName: agent.agentName }, fn);

export const getCurrentAgent = (): AgentAuditInfo | null => storage.getStore() ?? null;
