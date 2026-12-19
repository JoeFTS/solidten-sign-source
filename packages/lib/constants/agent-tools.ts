import type { AgentScope } from './agent-token';

/**
 * Solid Ten Sign: the tools of the agent endpoint (`/api/mcp`).
 *
 * This list is the whole surface an agent has. There is no tool that sends a document for
 * signature and no tool that signs. `agent-tools.test.ts` holds that rule.
 */
export type AgentToolDefinition = {
  name: string;
  title: string;
  /** The one scope a token needs for this tool. */
  scope: AgentScope;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
};

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const AGENT_TOOLS = [
  { name: 'list_templates', title: 'List templates', scope: 'read', annotations: readOnly },
  { name: 'list_envelopes', title: 'List documents', scope: 'read', annotations: readOnly },
  { name: 'get_status', title: 'Get document status', scope: 'read', annotations: readOnly },
  { name: 'get_audit_trail', title: 'Get document audit trail', scope: 'read', annotations: readOnly },
  {
    name: 'download_signed',
    title: 'Get links to the signed PDF and certificate',
    scope: 'read',
    annotations: readOnly,
  },
  { name: 'get_events', title: 'Get recent events', scope: 'read', annotations: readOnly },
  {
    name: 'draft_from_template',
    title: 'Create a draft from a template',
    scope: 'draft',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'draft_from_pdf',
    title: 'Create a draft from a PDF',
    scope: 'draft',
    // Field detection, when it is configured, sends page images to the configured model.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'set_recipients_and_fields',
    title: 'Set the recipients and fields of a draft',
    scope: 'draft',
    // Replaces the recipient list or the field list of the draft.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'request_send_approval',
    title: 'Ask a person to review and send a draft',
    scope: 'draft',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'send_reminder',
    title: 'Send a reminder to recipients who have not signed',
    scope: 'remind',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'cancel_envelope',
    title: 'Cancel a sent document',
    scope: 'cancel',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
] as const satisfies readonly AgentToolDefinition[];

export type AgentToolName = (typeof AGENT_TOOLS)[number]['name'];

export const getAgentTool = (name: string): AgentToolDefinition | undefined =>
  AGENT_TOOLS.find((tool) => tool.name === name);

/** A tool is allowed only when the token holds the tool's scope. An unknown tool is never allowed. */
export const isAgentToolAllowed = (name: string, scopes: readonly string[]): boolean => {
  const tool = getAgentTool(name);

  return tool !== undefined && scopes.includes(tool.scope);
};

export const getAllowedAgentTools = (scopes: readonly string[]): AgentToolDefinition[] =>
  AGENT_TOOLS.filter((tool) => scopes.includes(tool.scope));
