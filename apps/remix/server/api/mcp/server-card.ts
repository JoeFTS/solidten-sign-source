import {
  AGENT_MCP_SERVER_NAME,
  AGENT_MCP_SERVER_TITLE,
  AGENT_MCP_SERVER_VERSION,
} from '@documenso/lib/constants/agent-mcp';
import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { NEXT_PUBLIC_ST_SOURCE_URL } from '@documenso/lib/constants/source-code';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/sdk/types.js';

export const SERVER_CARD_MEDIA_TYPE = 'application/mcp-server-card+json';

/**
 * Solid Ten Sign: the MCP Server Card of this host (`GET /api/mcp/server-card`).
 *
 * A public file that tells a client or a catalog how to connect: the URL, the transport and
 * that an agent token goes in the Authorization header. It holds no secret, no team data and
 * no tool list. Format: the MCP Server Card extension (modelcontextprotocol/ext-server-card).
 */
export const buildServerCard = () => {
  const webapp = NEXT_PUBLIC_WEBAPP_URL();

  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json',
    name: `io.solidten/${AGENT_MCP_SERVER_NAME}`,
    version: AGENT_MCP_SERVER_VERSION,
    title: AGENT_MCP_SERVER_TITLE,
    description: 'Prepare documents for signature and check their status. A person sends.',
    websiteUrl: webapp,
    repository: { url: NEXT_PUBLIC_ST_SOURCE_URL(), source: 'github' },
    icons: [{ src: `${webapp}/android-chrome-192x192.png`, mimeType: 'image/png', sizes: ['192x192'] }],
    remotes: [
      {
        type: 'streamable-http',
        url: `${webapp}/api/mcp`,
        headers: [
          {
            name: 'Authorization',
            description: 'An agent token. A team admin makes one in Team settings > Agents.',
            isRequired: true,
            isSecret: true,
            value: 'Bearer {token}',
            variables: {
              token: {
                description: 'The agent token (starts with agt_).',
                isRequired: true,
                isSecret: true,
                placeholder: 'agt_...',
              },
            },
          },
        ],
        supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
  };
};
