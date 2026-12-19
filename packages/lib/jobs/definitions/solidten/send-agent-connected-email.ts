import { z } from 'zod';

import type { JobDefinition } from '../../client/_internal/job';

const SEND_AGENT_CONNECTED_EMAIL_JOB_DEFINITION_ID = 'send.solidten.agent-connected.email';

/**
 * Solid Ten Sign: tells a person by email that an assistant was connected with their sign-in.
 * The person who pressed Allow is the one who can tell whether they meant to: the mail names
 * the assistant and gives the way to end the connection.
 */
export const ZSendAgentConnectedEmailPayloadSchema = z.object({
  agentTokenId: z.number(),
  /** The site the browser went back to after Allow, or null for a program on the own computer. */
  returnHost: z.string().nullable(),
});

export type TSendAgentConnectedEmailJobDefinition = z.infer<typeof ZSendAgentConnectedEmailPayloadSchema>;

export const SEND_AGENT_CONNECTED_EMAIL_JOB_DEFINITION = {
  id: SEND_AGENT_CONNECTED_EMAIL_JOB_DEFINITION_ID,
  name: 'Send Solid Ten Sign Assistant Connected Email',
  version: '1.0.0',
  trigger: {
    name: SEND_AGENT_CONNECTED_EMAIL_JOB_DEFINITION_ID,
    schema: ZSendAgentConnectedEmailPayloadSchema,
  },
  handler: async ({ payload, io }) => {
    const handler = await import('./send-agent-connected-email.handler');

    await handler.run({ payload, io });
  },
} as const satisfies JobDefinition<
  typeof SEND_AGENT_CONNECTED_EMAIL_JOB_DEFINITION_ID,
  TSendAgentConnectedEmailJobDefinition
>;
