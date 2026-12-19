/**
 * Solid Ten Sign: how each agent program connects to the agent endpoint (/api/mcp).
 *
 * One list, used by Team settings > Agents ("Connect") and checked by a unit test. Each recipe
 * is a few steps and the text to paste. The texts name the menus of other products, so they
 * are English only and are not in the translation catalogs.
 *
 * `checked` says how far a recipe is proven:
 * - tested: we connected this program to a Solid Ten Sign server.
 * - docs: taken from the product's own documentation (December 2026).
 * - unverified: the product's documentation does not show this path in full.
 */
export const AGENT_TOKEN_PLACEHOLDER = 'agt_YOUR_TOKEN';

export const AGENT_CLIENT_GROUPS = {
  coding: 'Coding agents',
  assistant: 'Assistants',
  agent: 'Personal agents',
  automation: 'Automation',
  other: 'Other',
} as const;

export type AgentClientGroup = keyof typeof AGENT_CLIENT_GROUPS;

export type AgentClientSnippet = {
  /** Where the text goes: a file path, "Terminal", or a field name. */
  label: string;
  code: string;
  /** Set when `code` is one JSON document, so a test can parse it. */
  json?: boolean;
};

export type AgentClientRecipe = {
  id: string;
  name: string;
  group: AgentClientGroup;
  steps: string[];
  snippets: AgentClientSnippet[];
  note?: string;
  checked: 'tested' | 'docs' | 'unverified';
  /** The product connects with a browser sign-in (OAuth), not with a pasted token. */
  usesBrowserSignIn?: boolean;
  /** The product accepts only a browser sign-in, and this server has it switched off. */
  needsBrowserSignIn?: boolean;
};

export type AgentClientRecipeOptions = {
  /** The address of the agent endpoint, for example https://sign.example.com/api/mcp. */
  url: string;
  /** The agent token. Leave it out to show a placeholder. */
  token?: string;
  /** True when this server offers the browser sign-in (NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED). */
  signIn?: boolean;
};

const SERVER_KEY = 'solid-ten-sign';

const json = (value: unknown) => JSON.stringify(value, null, 2);

const mcpServersFile = (entry: Record<string, unknown>, wrapper = 'mcpServers') =>
  json({ [wrapper]: { [SERVER_KEY]: entry } });

const KEEP_OUT_OF_GIT = 'The file now holds the token. Keep it out of git.';

const NEEDS_PUBLIC_ADDRESS =
  'This product calls from its own servers, so your Solid Ten Sign address must be reachable from the internet over HTTPS on port 443.';

const BROWSER_SIGN_IN_ONLY =
  'This product connects only with a browser sign-in (OAuth). The browser sign-in is switched off on this Solid Ten Sign, so this product cannot connect. The server admin can switch it on (NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED).';

const SIGN_IN_STEP =
  'The product opens Solid Ten Sign. Sign in, pick the team and the permissions, and press Allow. No token is needed.';

const SIGN_IN_NOTE =
  'The connection then shows in your Solid Ten Sign security settings under "Connected assistants", where you can disconnect it.';

/** A product that takes only a browser sign-in: its steps when the sign-in is on, a reason when it is off. */
const signInRecipe = (
  signIn: boolean | undefined,
  base: Pick<AgentClientRecipe, 'id' | 'name' | 'group'>,
  on: Pick<AgentClientRecipe, 'steps' | 'snippets' | 'note' | 'checked'>,
  offNote: string,
): AgentClientRecipe =>
  signIn
    ? { ...base, ...on, usesBrowserSignIn: true }
    : { ...base, checked: 'docs', needsBrowserSignIn: true, steps: [], snippets: [], note: offNote };

export const getAgentClientRecipes = ({ url, token, signIn }: AgentClientRecipeOptions): AgentClientRecipe[] => {
  const site = url.replace(/\/api\/mcp$/, '');
  const tok = token || AGENT_TOKEN_PLACEHOLDER;
  const bearer = `Bearer ${tok}`;
  const headers = { Authorization: bearer };

  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      group: 'coding',
      checked: 'docs',
      steps: ['Run this command in a terminal.', 'Start Claude Code and type /mcp to see the connection.'],
      snippets: [
        {
          label: 'Terminal',
          code: `claude mcp add --transport http ${SERVER_KEY} ${url} \\\n  --header "Authorization: ${bearer}"`,
        },
      ],
      note: 'Add "--scope user" to use the agent in every project.',
    },
    {
      id: 'claude-apps',
      name: 'Claude (web, desktop, mobile)',
      group: 'assistant',
      checked: 'docs',
      steps: [
        'In Claude, open Customize > Connectors.',
        'Select "+ Add", then "Add custom connector".',
        'Paste the address and select Continue.',
        'Set "Sign-in method" to "API key" and paste the token.',
        'Set "Send as" to "Authorization: Bearer" and select Add.',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'API key', code: tok },
      ],
      note: `${NEEDS_PUBLIC_ADDRESS} On a Team or Enterprise plan an owner adds the connector first.`,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      group: 'coding',
      checked: 'docs',
      steps: ['Open the file ~/.cursor/mcp.json (make it if it does not exist).', 'Paste this and save.'],
      snippets: [{ label: '~/.cursor/mcp.json', code: mcpServersFile({ url, headers }), json: true }],
      note: `If the file already has "mcpServers", add only the "${SERVER_KEY}" entry to it. ${KEEP_OUT_OF_GIT}`,
    },
    {
      id: 'vscode',
      name: 'VS Code (GitHub Copilot)',
      group: 'coding',
      checked: 'docs',
      steps: [
        'Open the file ~/.copilot/mcp-config.json (make it if it does not exist).',
        'Paste this and save.',
        'For one project only, use a file named .mcp.json in the project folder.',
      ],
      snippets: [
        { label: '~/.copilot/mcp-config.json', code: mcpServersFile({ type: 'http', url, headers }), json: true },
      ],
      note: KEEP_OUT_OF_GIT,
    },
    {
      id: 'codex',
      name: 'Codex (OpenAI)',
      group: 'coding',
      checked: 'docs',
      steps: [
        'Add these lines to the file ~/.codex/config.toml.',
        'Set the token in the environment that starts Codex.',
      ],
      snippets: [
        {
          label: '~/.codex/config.toml',
          code: `[mcp_servers.${SERVER_KEY}]\nurl = "${url}"\nbearer_token_env_var = "SOLIDTEN_SIGN_TOKEN"`,
        },
        { label: 'Terminal', code: `export SOLIDTEN_SIGN_TOKEN="${tok}"` },
      ],
      note: 'Codex adds "Bearer" itself. If the variable is empty, Codex connects without a token and gets refused.',
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      group: 'coding',
      checked: 'docs',
      steps: ['Run this command in a terminal.'],
      snippets: [
        {
          label: 'Terminal',
          code: `gemini mcp add --transport http \\\n  --header "Authorization: ${bearer}" ${SERVER_KEY} ${url}`,
        },
      ],
      note: 'In ~/.gemini/settings.json the address key is "httpUrl", not "url".',
    },
    {
      id: 'windsurf',
      name: 'Windsurf / Devin',
      group: 'coding',
      checked: 'docs',
      steps: ['Open the file ~/.config/devin/mcp_config.json (make it if it does not exist).', 'Paste this and save.'],
      snippets: [{ label: '~/.config/devin/mcp_config.json', code: mcpServersFile({ url, headers }), json: true }],
      note: `Older Windsurf versions read ~/.codeium/windsurf/mcp_config.json and name the address key "serverUrl". ${KEEP_OUT_OF_GIT}`,
    },
    {
      id: 'cline',
      name: 'Cline',
      group: 'coding',
      checked: 'docs',
      steps: ['Run this command, or open MCP Servers > Configure in the editor and paste the JSON.'],
      snippets: [
        {
          label: 'Terminal',
          code: `cline mcp add ${SERVER_KEY} ${url} --transport http \\\n  --header "Authorization: ${bearer}" --yes`,
        },
        {
          label: 'cline_mcp_settings.json',
          code: mcpServersFile({ type: 'streamableHttp', url, headers }),
          json: true,
        },
      ],
      note: 'Keep "type": without it Cline uses an older transport that this server does not offer.',
    },
    {
      id: 'opencode',
      name: 'opencode',
      group: 'coding',
      checked: 'docs',
      steps: ['Add this to opencode.json.'],
      snippets: [{ label: 'opencode.json', code: mcpServersFile({ type: 'remote', url, headers }, 'mcp'), json: true }],
      note: KEEP_OUT_OF_GIT,
    },
    {
      id: 'zed',
      name: 'Zed',
      group: 'coding',
      checked: 'docs',
      steps: ['Open Settings > AI > MCP Servers > Add Server > Add Remote Server, or add this to the settings file.'],
      snippets: [{ label: 'settings.json', code: mcpServersFile({ url, headers }, 'context_servers'), json: true }],
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      group: 'agent',
      checked: 'tested',
      steps: [
        'Add the first block to ~/.hermes/config.yaml.',
        'Add the token line to ~/.hermes/.env.',
        'Type /reload mcp in Hermes, or start a new session.',
        'Check it: hermes mcp test solidten_sign',
      ],
      snippets: [
        {
          label: '~/.hermes/config.yaml',
          code: `mcp_servers:\n  solidten_sign:\n    url: "${url}"\n    headers:\n      Authorization: "Bearer \${SOLIDTEN_SIGN_TOKEN}"`,
        },
        { label: '~/.hermes/.env', code: `SOLIDTEN_SIGN_TOKEN=${tok}` },
      ],
      note: 'If the file already has "mcp_servers", add only the "solidten_sign" entry to it.',
    },
    {
      id: 'openclaw',
      name: 'OpenClaw',
      group: 'agent',
      checked: 'tested',
      steps: [
        'Set the token in the environment that starts OpenClaw.',
        'Run the second command.',
        `Check it: openclaw mcp probe ${SERVER_KEY}`,
      ],
      snippets: [
        { label: 'Terminal', code: `export SOLIDTEN_SIGN_TOKEN="${tok}"` },
        {
          label: 'Terminal',
          code: `openclaw mcp set ${SERVER_KEY} '${JSON.stringify({
            url,
            transport: 'streamable-http',
            // biome-ignore lint/suspicious/noTemplateCurlyInString: the program expands this itself
            headers: { Authorization: 'Bearer ${SOLIDTEN_SIGN_TOKEN}' },
          })}'`,
        },
      ],
      note: 'Keep "transport": without it OpenClaw uses an older transport that this server does not offer.',
    },
    {
      id: 'grok',
      name: 'Grok',
      group: 'assistant',
      checked: 'unverified',
      steps: [
        'In Grok, open grok.com/connectors and select New Connector > Custom.',
        'Paste the address. When Grok asks for authentication, give the token as an API key.',
        'A bot that uses the xAI API adds the tool below to its request.',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'API key', code: tok },
        {
          label: 'xAI API tool',
          code: json({ type: 'mcp', server_url: url, server_label: 'solid_ten_sign', authorization: tok }),
          json: true,
        },
      ],
      note: `${NEEDS_PUBLIC_ADDRESS} The xAI API path is from xAI's documentation. Their documentation does not show the API-key form of the Grok app, so that path is not confirmed.`,
    },
    {
      id: 'muse',
      name: 'Meta Muse',
      group: 'assistant',
      checked: 'unverified',
      steps: [
        'Muse Code (terminal): add the block below to its settings file, with the token in the environment.',
        'Muse app: ask Muse to build a custom integration, and give it the address and the token when it asks. Choose "API key or header" as the sign-in.',
      ],
      snippets: [
        {
          label: 'Muse Code settings (~/.config/muse/settings.json)',
          code: json({
            mcp_servers: {
              solid_ten_sign: {
                transport: 'streamable_http',
                url,
                // biome-ignore lint/suspicious/noTemplateCurlyInString: the program expands this itself
                headers: { Authorization: 'Bearer ${SOLIDTEN_SIGN_TOKEN}' },
              },
            },
          }),
          json: true,
        },
        { label: 'Terminal', code: `export SOLIDTEN_SIGN_TOKEN="${tok}"` },
        {
          label: 'Message to the Muse app',
          code: `Build a custom integration to the MCP server at ${url} (Streamable HTTP). It needs the header "Authorization: Bearer <token>". I will give you the token.`,
        },
      ],
      note: `The Muse Code block is from Meta's documentation; the file path is not confirmed there. The Muse app path is not confirmed by Meta's documentation. ${NEEDS_PUBLIC_ADDRESS}`,
    },
    {
      id: 'mistral',
      name: 'Mistral (Le Chat)',
      group: 'assistant',
      checked: 'docs',
      steps: [
        'Open Connectors > Add Connector > Custom MCP Connector.',
        'Give a name without spaces and paste the address. Select Connect.',
        'Choose "HTTP Bearer Token" and paste the token.',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'Bearer token', code: tok },
      ],
      note: `Only an admin of the workspace can add a connector. ${NEEDS_PUBLIC_ADDRESS}`,
    },
    {
      id: 'perplexity',
      name: 'Perplexity',
      group: 'assistant',
      checked: 'docs',
      steps: [
        'Open Plugins > Add custom > Add MCP connector > Remote.',
        'Give a name and paste the address.',
        'Under Advanced, set Authentication to "API Key" and Transport to "Streamable HTTP". Paste the token.',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'API key', code: tok },
      ],
      note: NEEDS_PUBLIC_ADDRESS,
    },
    {
      id: 'copilot-studio',
      name: 'Microsoft Copilot Studio',
      group: 'assistant',
      checked: 'docs',
      steps: [
        'In your agent, open Tools > Add a tool > New tool > Model Context Protocol.',
        'Give a name and a description, and paste the address.',
        'Set Authentication to "API key", Type "Header", and the header name X-Api-Key.',
        'Create the connection and paste the token as the key.',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'Header name', code: 'X-Api-Key' },
        { label: 'Key', code: tok },
      ],
      note: NEEDS_PUBLIC_ADDRESS,
    },
    {
      id: 'n8n',
      name: 'n8n',
      group: 'automation',
      checked: 'docs',
      steps: [
        'Add an "MCP Client Tool" node to an AI Agent.',
        'Paste the address in Endpoint. Keep Server Transport on "HTTP Streamable".',
        'Set Authentication to "Bearer Auth", make a credential, and paste the token.',
      ],
      snippets: [
        { label: 'Endpoint', code: url },
        { label: 'Bearer token', code: tok },
      ],
    },
    {
      id: 'zapier',
      name: 'Zapier',
      group: 'automation',
      checked: 'docs',
      steps: [
        'Open Apps > Add connection > MCP Client.',
        'Paste the address. Set Transport to "Streamable HTTP" and OAuth to "No".',
        'Paste the token in Bearer Token.',
      ],
      snippets: [
        { label: 'Server URL', code: url },
        { label: 'Bearer token', code: tok },
      ],
      note: NEEDS_PUBLIC_ADDRESS,
    },
    {
      id: 'make',
      name: 'Make',
      group: 'automation',
      checked: 'unverified',
      steps: [
        'Add an "MCP Client" module and select "New MCP Server".',
        'Paste the address, and paste the token in "API Key / Access token".',
      ],
      snippets: [
        { label: 'URL', code: url },
        { label: 'API key / access token', code: tok },
      ],
      note: `Make's documentation does not say how it sends the key. If the connection is refused, tell your Solid Ten Sign admin. ${NEEDS_PUBLIC_ADDRESS}`,
    },
    signInRecipe(
      signIn,
      { id: 'chatgpt', name: 'ChatGPT', group: 'assistant' },
      {
        checked: 'unverified',
        steps: [
          'In ChatGPT, open the settings for apps and connectors and create a custom connector. It needs a Business, Enterprise or Edu plan; on some plans only an admin can do it.',
          'Paste the address below and choose OAuth as the authentication.',
          SIGN_IN_STEP,
        ],
        snippets: [{ label: 'Address', code: url }],
        note: `${SIGN_IN_NOTE} ${NEEDS_PUBLIC_ADDRESS}`,
      },
      `${BROWSER_SIGN_IN_ONLY} A bot that uses the OpenAI API can connect with a token: see the Agents guide.`,
    ),
    signInRecipe(
      signIn,
      { id: 'gemini-app', name: 'Gemini app', group: 'assistant' },
      {
        checked: 'unverified',
        steps: [
          'Open gemini.google.com > Settings > Connected Apps > Add a custom app.',
          'Paste the address below.',
          SIGN_IN_STEP,
        ],
        snippets: [{ label: 'Address', code: url }],
        note: `Google offers custom apps to some accounts only. The server admin must add Gemini's return address to the allowed return addresses first. ${SIGN_IN_NOTE} ${NEEDS_PUBLIC_ADDRESS}`,
      },
      `${BROWSER_SIGN_IN_ONLY} Gemini CLI and the Gemini API can connect with a token.`,
    ),
    signInRecipe(
      signIn,
      { id: 'gemini-enterprise', name: 'Gemini Enterprise', group: 'assistant' },
      {
        checked: 'unverified',
        steps: [
          'Run the command below once. The answer holds a "client_id" and a "client_secret" for Gemini Enterprise. Keep the secret safe.',
          'In Gemini Enterprise, add a custom MCP server data store with the address below.',
          'Enter the client ID, the client secret, the authorization URL, the token URL and the scopes. Keep PKCE and "Use HTTP Basic Authentication" switched on.',
          'Each person then signs in to Solid Ten Sign, picks the team and the permissions, and presses Allow.',
        ],
        snippets: [
          {
            label: 'Terminal (run once)',
            code: `curl -X POST ${url}/oauth/register \\\n  -H "Content-Type: application/json" \\\n  -d '{"client_name":"Gemini Enterprise","redirect_uris":["https://vertexaisearch.cloud.google.com/oauth-redirect"],"token_endpoint_auth_method":"client_secret_basic"}'`,
          },
          { label: 'Address', code: url },
          { label: 'Authorization URL', code: `${site}/oauth/authorize` },
          { label: 'Token URL', code: `${url}/oauth/token` },
          { label: 'Scopes', code: 'read draft offline_access' },
        ],
        note: `Use the client ID within 7 days, or run the command again. ${NEEDS_PUBLIC_ADDRESS}`,
      },
      BROWSER_SIGN_IN_ONLY,
    ),
    signInRecipe(
      signIn,
      { id: 'm365-copilot', name: 'Microsoft 365 Copilot', group: 'assistant' },
      {
        checked: 'unverified',
        steps: [
          'In your declarative agent, add an MCP plugin with the address below.',
          'For the authentication choose OAuth with dynamic client registration (DCR).',
          SIGN_IN_STEP,
        ],
        snippets: [{ label: 'Address', code: url }],
        note: `${SIGN_IN_NOTE} ${NEEDS_PUBLIC_ADDRESS}`,
      },
      `${BROWSER_SIGN_IN_ONLY} An agent made in Microsoft Copilot Studio can connect with a token and can be published to Microsoft 365 Copilot.`,
    ),
    {
      id: 'other',
      name: 'Another program',
      group: 'other',
      checked: 'tested',
      steps: [
        'Look for "MCP server", "connector" or "tool" in the settings of the program.',
        'Choose a remote server with the transport "Streamable HTTP" (also named "HTTP").',
        'Give the address and this header. If the program has only an "API key" or "Bearer token" field, paste the token alone.',
        'Many programs read a JSON file in this form.',
        'For a program that can start only local servers, use the last block (it needs Node.js).',
      ],
      snippets: [
        { label: 'Address', code: url },
        { label: 'Header', code: `Authorization: ${bearer}` },
        { label: 'JSON config', code: mcpServersFile({ type: 'http', url, headers }), json: true },
        {
          label: 'Bridge for local-only programs',
          code: mcpServersFile({
            command: 'npx',
            args: [
              '-y',
              'mcp-remote',
              url,
              '--header',
              // biome-ignore lint/suspicious/noTemplateCurlyInString: the program expands this itself
              'Authorization:${AUTH_HEADER}',
              '--transport',
              'http-only',
              '--no-oauth',
            ],
            env: { AUTH_HEADER: bearer },
          }),
          json: true,
        },
      ],
      note: 'A program that cannot set the Authorization header can send the token in a header named X-Api-Key.',
    },
  ];
};

/** The agent endpoint of this server. */
export const formatAgentMcpUrl = (webappUrl: string) => `${webappUrl.replace(/\/+$/, '')}/api/mcp`;
