import type { AgentToolName } from '@documenso/lib/constants/agent-tools';
import { getAgentTool, isAgentToolAllowed } from '@documenso/lib/constants/agent-tools';
import { AppError } from '@documenso/lib/errors/app-error';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';

import type { AgentContext } from './agent-request';
import { DATA_NOTICE } from './shape';

type ToolOutput = Record<string, unknown>;

export type AgentTool = {
  name: AgentToolName;
  register: (server: McpServer, ctx: AgentContext, log: (data: Record<string, unknown>) => void) => void;
};

const toResult = (output: ToolOutput): CallToolResult => {
  const structuredContent = { ...output, notice: DATA_NOTICE };

  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
};

const toErrorResult = (message: string, code: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ error: message, code }) }],
});

/**
 * Solid Ten Sign: one tool of the agent endpoint.
 *
 * Title, scope and annotations come from the catalog (`AGENT_TOOLS`), so a tool cannot be
 * registered without them. The scope is checked again on every call: a tool that is not listed
 * for a token is still refused when the token calls it by name.
 */
export const defineTool = <Shape extends z.ZodRawShape>(definition: {
  name: AgentToolName;
  description: string;
  inputSchema: Shape;
  run: (args: z.objectOutputType<Shape, z.ZodTypeAny>, ctx: AgentContext) => Promise<ToolOutput>;
}): AgentTool => ({
  name: definition.name,
  register: (server, ctx, log) => {
    const catalog = getAgentTool(definition.name);

    if (!catalog) {
      throw new Error(`Agent tool "${definition.name}" is not in the catalog`);
    }

    server.registerTool(
      definition.name,
      {
        title: catalog.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
        annotations: { title: catalog.title, ...catalog.annotations },
      },
      // The SDK validates the arguments against `inputSchema` before this runs.
      (async (args: z.objectOutputType<Shape, z.ZodTypeAny>): Promise<CallToolResult> => {
        if (!isAgentToolAllowed(definition.name, ctx.agent.scopes)) {
          log({ tool: definition.name, outcome: 'refused_scope' });

          return toErrorResult(
            `This agent token does not have the "${catalog.scope}" permission. An owner can turn it on under Team Settings, Agents.`,
            'AGENT_SCOPE_MISSING',
          );
        }

        try {
          const output = await definition.run(args, ctx);

          log({ tool: definition.name, outcome: 'ok' });

          return toResult(output);
        } catch (error) {
          if (error instanceof AppError) {
            log({ tool: definition.name, outcome: 'refused', code: error.code });

            return toErrorResult(error.message || error.code, error.code);
          }

          log({ tool: definition.name, outcome: 'error', error });

          // The cause stays in the server log. An agent gets no internals.
          return toErrorResult('The server could not complete this action. Try again later.', 'INTERNAL_ERROR');
        }
        // biome-ignore lint/suspicious/noExplicitAny: the SDK's callback type does not accept a generic shape.
      }) as any,
    );
  },
});
