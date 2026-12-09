import { z } from 'zod';

import type { JobDefinition } from '../../client/_internal/job';

const SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_ID = 'send.st.confidential.link.request.email';

const SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_SCHEMA = z.object({
  requestId: z.string(),
  /** The approval token, encrypted (confidential-link-request.ts); the request row keeps only a hash. */
  sealedToken: z.string(),
});

export type TSendConfidentialLinkRequestEmailJobDefinition = z.infer<
  typeof SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_SCHEMA
>;

export const SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION = {
  id: SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_ID,
  name: 'Send Confidential Link Request Email',
  version: '1.0.0',
  trigger: {
    name: SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_ID,
    schema: SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_SCHEMA,
  },
  handler: async ({ payload, io }) => {
    const handler = await import('./send-confidential-link-request-email.handler');

    await handler.run({ payload, io });
  },
} as const satisfies JobDefinition<
  typeof SEND_CONFIDENTIAL_LINK_REQUEST_EMAIL_JOB_DEFINITION_ID,
  TSendConfidentialLinkRequestEmailJobDefinition
>;
