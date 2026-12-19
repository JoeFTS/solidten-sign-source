# Connect an agent program

This page shows how each agent program connects to Solid Ten Sign. For what an agent can and cannot do, read [Agents (MCP)](./agents.md).

The fastest way is in the app: **Team settings > Agents > Add agent**. After you add an agent, pick your program and the app shows the complete text to paste, with your address and token. **How to connect** on the same page shows the same steps later, with a placeholder for the token.

Every program needs the same two things:

| | |
| --- | --- |
| Address | `https://<your-host>/api/mcp` (transport: Streamable HTTP, also named "HTTP") |
| Header | `Authorization: Bearer agt_...` |

A program that cannot set the `Authorization` header can send the bare token in a header named `X-Api-Key`.

In the examples below the address is `https://sign.example.com/api/mcp` and the token is in the environment variable `SOLIDTEN_SIGN_TOKEN`. Keep the token out of files that go into git.

## Which programs can connect

| Program | Connects | How far we checked |
| --- | --- | --- |
| Claude Code, Cursor, VS Code (Copilot), Codex, Gemini CLI, Windsurf / Devin, Cline, Roo Code, Zed, Junie, Kiro, opencode | Yes | Product documentation |
| Hermes Agent, OpenClaw | Yes | Tested against Solid Ten Sign |
| Claude (web, desktop, mobile) | Yes | Product documentation |
| Mistral (Le Chat), Perplexity, Microsoft Copilot Studio | Yes | Product documentation |
| n8n, Zapier | Yes | Product documentation |
| OpenAI API, Anthropic API, xAI (Grok) API, Gemini API | Yes | Product documentation |
| Agent SDKs (OpenAI Agents, Claude Agent, Vercel AI, LangChain, LlamaIndex, CrewAI, Pydantic AI, Google ADK, Microsoft Agent Framework, Mastra) | Yes | Vercel AI SDK and the MCP SDK tested; the others from documentation |
| Meta Muse Code | Yes | Product documentation (file path not confirmed) |
| Grok app, Meta Muse app, Make | Probably | Not confirmed by the product's documentation |
| ChatGPT, Gemini app, Gemini Enterprise, Microsoft 365 Copilot | Only with the [browser sign-in](#browser-sign-in) switched on | Not tested with the products. The sign-in is tested with the MCP SDK clients (versions 1 and 2) |

Hosted assistants (Claude, Grok, Mistral, Perplexity, Copilot Studio, Zapier, the model APIs) call from their own servers. Your Solid Ten Sign address must then be reachable from the internet over HTTPS on port 443. Programs on your own computer or server (Claude Code, Cursor, Hermes, OpenClaw, n8n) can also reach a private address.

Checked in December 2026. These products change often: if a step does not match what you see, use [Another program](#another-program).

## Browser sign-in

Some products take no token. They open Solid Ten Sign in a browser, and a person signs in and presses **Allow**. The server admin switches this on with `NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED=true` (see the [Agents guide](agents.md#browser-sign-in)). Without the switch these products cannot connect.

What the person does:

1. In the product, add a custom MCP connector with the address `https://sign.example.com/api/mcp`. Choose OAuth if the product asks.
2. The product opens Solid Ten Sign. Sign in.
3. Pick the team and the permissions. Read and Prepare drafts are ticked. Send reminders and Cancel documents are never ticked for you, and only a person who manages the team sees them.
4. Press **Allow**. Solid Ten Sign asks for your authenticator code if your account uses one, and asks you to sign in again if your sign-in is older than 10 minutes.

Press Allow only for a connection that you started yourself, just now. A link to this page that another person sent you connects *their* assistant to *your* documents.

The connection shows in your settings under **Security > Connected assistants**, where you disconnect it. Team admins see it on the Agents page and can revoke it.

Notes for each product:

- **ChatGPT**: a custom connector needs a Business, Enterprise or Edu plan; on some plans only an admin can add it.
- **Gemini app**: the server admin must first add Gemini's return address (`https://oauth-redirect.googleusercontent.com/r/<id>`, shown by Gemini or in the refusal message) to `NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS`. Then add a custom MCP connector with the address. Reports say this flow is not yet reliable. Solid Ten Sign replaces the refresh token at each use for a program without a client secret; if the connection stops after about an hour, register the product by hand with a secret, as for Gemini Enterprise below, with the return address that Gemini shows.
- **Microsoft 365 Copilot**: add the MCP server with dynamic discovery. Copilot Studio in "Manual" OAuth mode may not send PKCE; Solid Ten Sign refuses a sign-in without PKCE. Use dynamic discovery, or a token in the `X-Api-Key` header.
- **Copilot Studio connector**: its return address (`https://global.consent.azure-apim.net/redirect/<your connector>`) is not accepted until the server admin adds that exact address to `NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS`.
- **Gemini Enterprise** cannot register itself. Register it once by hand and enter the result in Gemini Enterprise:

```bash
curl -X POST https://sign.example.com/api/mcp/oauth/register \
  -H "Content-Type: application/json" \
  -d '{"client_name":"Gemini Enterprise","redirect_uris":["https://vertexaisearch.cloud.google.com/oauth-redirect"],"token_endpoint_auth_method":"client_secret_basic"}'
```

The answer holds a `client_id` and a `client_secret` (shown once). In Gemini Enterprise enter them with the authorization URL `https://sign.example.com/oauth/authorize`, the token URL `https://sign.example.com/api/mcp/oauth/token` and the scopes `read draft offline_access`. Keep PKCE and HTTP Basic authentication switched on. Use the client ID within 7 days, or run the command again.

These products call from their own servers, so the Solid Ten Sign address must be reachable from the internet over HTTPS on port 443.

Programs that take a token (all the programs below) can also use the browser sign-in when it is on: leave the token out, and the program opens the browser.

## Coding agents

### Claude Code

```sh
claude mcp add --transport http solid-ten-sign https://sign.example.com/api/mcp \
  --header "Authorization: Bearer $SOLIDTEN_SIGN_TOKEN"
```

Add `--scope user` to use it in every project. In a `.mcp.json` file, `"type": "http"` is required:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "type": "http",
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${SOLIDTEN_SIGN_TOKEN}" }
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${env:SOLIDTEN_SIGN_TOKEN}" }
    }
  }
}
```

### VS Code (GitHub Copilot)

`~/.copilot/mcp-config.json`, or `.mcp.json` in the project folder:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "type": "http",
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${SOLIDTEN_SIGN_TOKEN}" }
    }
  }
}
```

The older `.vscode/mcp.json` format uses the key `servers` in place of `mcpServers`.

### Codex (OpenAI)

`~/.codex/config.toml`. Codex adds "Bearer" itself:

```toml
[mcp_servers.solid-ten-sign]
url = "https://sign.example.com/api/mcp"
bearer_token_env_var = "SOLIDTEN_SIGN_TOKEN"
```

### Gemini CLI

```sh
gemini mcp add --transport http \
  --header "Authorization: Bearer $SOLIDTEN_SIGN_TOKEN" solid-ten-sign https://sign.example.com/api/mcp
```

In `~/.gemini/settings.json` the address key is `httpUrl`. The key `url` selects an older transport that this server does not offer.

### Windsurf / Devin

`~/.config/devin/mcp_config.json`:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer agt_..." }
    }
  }
}
```

Older Windsurf versions read `~/.codeium/windsurf/mcp_config.json` and name the address key `serverUrl`.

### Cline, Roo Code, Zed, Junie, Kiro, opencode

These read the same kind of JSON. The differences:

| Program | File | Wrapper key | `type` |
| --- | --- | --- | --- |
| Cline | `cline_mcp_settings.json` (MCP Servers > Configure) | `mcpServers` | `"streamableHttp"` (required) |
| Roo Code | `.roo/mcp.json` | `mcpServers` | `"streamable-http"` (required) |
| Zed | settings file | `context_servers` | none |
| Junie | `~/.jetbrains/mcp/mcp.json` | `mcpServers` | none |
| Kiro | `~/.kiro/settings/mcp.json` | `mcpServers` | none |
| opencode | `opencode.json` | `mcp` | `"remote"` (required) |

Each entry holds `"url"` and `"headers": { "Authorization": "Bearer agt_..." }`.

## Personal agents

### Hermes Agent

`~/.hermes/config.yaml`:

```yaml
mcp_servers:
  solidten_sign:
    url: "https://sign.example.com/api/mcp"
    headers:
      Authorization: "Bearer ${SOLIDTEN_SIGN_TOKEN}"
```

Put `SOLIDTEN_SIGN_TOKEN=agt_...` in `~/.hermes/.env`. Type `/reload mcp` or start a new session. Check the connection with `hermes mcp test solidten_sign`.

### OpenClaw

```sh
openclaw mcp set solid-ten-sign '{"url":"https://sign.example.com/api/mcp","transport":"streamable-http","headers":{"Authorization":"Bearer ${SOLIDTEN_SIGN_TOKEN}"}}'
openclaw mcp probe solid-ten-sign
```

Keep `"transport"`: without it OpenClaw uses an older transport. Set `SOLIDTEN_SIGN_TOKEN` in the environment that starts OpenClaw.

### Meta Muse

Muse Code (the terminal agent), in its settings file:

```json
{
  "mcp_servers": {
    "solid_ten_sign": {
      "transport": "streamable_http",
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${SOLIDTEN_SIGN_TOKEN}" }
    }
  }
}
```

The Muse app has no "add server" setting. Ask Muse to build a custom integration to the address, choose "API key or header" when it asks how to sign in, and give it the token. Meta's documentation does not confirm this path.

## Assistants

### Claude (web, desktop, mobile)

1. Open **Customize > Connectors**.
2. Select **+ Add**, then **Add custom connector**.
3. Paste the address and select **Continue**.
4. Set **Sign-in method** to **API key** and paste the token.
5. Set **Send as** to **Authorization: Bearer** and select **Add**.

On a Team or Enterprise plan an owner adds the connector first.

### Grok

In the Grok app: **grok.com/connectors > New Connector > Custom**, paste the address, and give the token as an API key when Grok asks. xAI's documentation does not show that form, so this path is not confirmed.

A bot that uses the xAI API adds this tool to its request:

```json
{ "type": "mcp", "server_url": "https://sign.example.com/api/mcp", "server_label": "solid_ten_sign", "authorization": "agt_..." }
```

### Mistral (Le Chat)

**Connectors > Add Connector > Custom MCP Connector**. Give a name without spaces, paste the address, select **Connect**, choose **HTTP Bearer Token** and paste the token. Only a workspace admin can add a connector.

### Perplexity

**Plugins > Add custom > Add MCP connector > Remote**. Give a name and the address. Under **Advanced**, set Authentication to **API Key** and Transport to **Streamable HTTP**, and paste the token.

### Microsoft Copilot Studio

In your agent: **Tools > Add a tool > New tool > Model Context Protocol**. Give a name, a description and the address. Set Authentication to **API key**, Type **Header**, header name `X-Api-Key`. Create the connection and paste the token as the key.

An agent made in Copilot Studio can be published to Microsoft 365 Copilot.

## Automation

### n8n

Add an **MCP Client Tool** node to an AI Agent. Paste the address in **Endpoint**, keep **Server Transport** on **HTTP Streamable**, set **Authentication** to **Bearer Auth** and paste the token in the credential.

### Zapier

**Apps > Add connection > MCP Client**. Paste the address, set Transport to **Streamable HTTP** and OAuth to **No**, and paste the token in **Bearer Token**.

### Make

Add an **MCP Client** module, select **New MCP Server**, paste the address, and paste the token in **API Key / Access token**. Make's documentation does not say how it sends the key, so this path is not confirmed.

## From your own code

### Model APIs

The model provider calls Solid Ten Sign for you. The token then passes through that provider.

OpenAI Responses API tool:

```json
{ "type": "mcp", "server_label": "solid_ten_sign", "server_url": "https://sign.example.com/api/mcp", "authorization": "agt_...", "require_approval": "always" }
```

Anthropic Messages API (`mcp_servers`):

```json
{ "type": "url", "url": "https://sign.example.com/api/mcp", "name": "solid_ten_sign", "authorization_token": "agt_..." }
```

Gemini API (Interactions):

```json
{ "type": "mcp_server", "name": "solid_ten_sign", "url": "https://sign.example.com/api/mcp", "headers": { "Authorization": "Bearer agt_..." } }
```

### Agent SDKs

Each SDK takes the address and the header. Three examples:

```python
# OpenAI Agents SDK (Python)
from agents.mcp import MCPServerStreamableHttp

sign = MCPServerStreamableHttp(name="solid-ten-sign", params={
    "url": "https://sign.example.com/api/mcp",
    "headers": {"Authorization": f"Bearer {os.environ['SOLIDTEN_SIGN_TOKEN']}"},
})
```

```python
# Claude Agent SDK (Python)
ClaudeAgentOptions(
    mcp_servers={"solid-ten-sign": {
        "type": "http",
        "url": "https://sign.example.com/api/mcp",
        "headers": {"Authorization": f"Bearer {os.environ['SOLIDTEN_SIGN_TOKEN']}"},
    }},
    allowed_tools=["mcp__solid-ten-sign__*"],
)
```

```ts
// Vercel AI SDK
import { createMCPClient } from '@ai-sdk/mcp';

const mcp = await createMCPClient({
  transport: {
    type: 'http',
    url: 'https://sign.example.com/api/mcp',
    headers: { Authorization: `Bearer ${process.env.SOLIDTEN_SIGN_TOKEN}` },
  },
});
```

LangChain, LlamaIndex, CrewAI, Pydantic AI, Google ADK, Microsoft Agent Framework and Mastra work the same way: a Streamable HTTP client with the address and the `Authorization` header.

## Another program

1. Look for "MCP server", "connector" or "tool" in the settings of the program.
2. Choose a remote server with the transport "Streamable HTTP" (also named "HTTP").
3. Give the address and the header `Authorization: Bearer agt_...`. If the program has only an "API key" or "Bearer token" field, paste the token alone.

Many programs read this JSON:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "type": "http",
      "url": "https://sign.example.com/api/mcp",
      "headers": { "Authorization": "Bearer agt_..." }
    }
  }
}
```

A program that can start only local servers can use the `mcp-remote` bridge (it needs Node.js). Write no space after `Authorization:`; some programs split the arguments at spaces:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://sign.example.com/api/mcp", "--header", "Authorization:${AUTH_HEADER}", "--transport", "http-only", "--no-oauth"],
      "env": { "AUTH_HEADER": "Bearer agt_..." }
    }
  }
}
```

## If the connection fails

| What you see | Cause | What to do |
| --- | --- | --- |
| 401, "needs an agent token" | No token, a wrong token, a revoked or expired token, or a team API token | Make a new agent in Team settings > Agents and paste its token |
| 404 on `/api/mcp` | The endpoint is switched off on the server | The server admin sets `NEXT_PRIVATE_ST_AGENT_MCP_ENABLED=true` |
| 403 `AGENT_PQ_TLS_REQUIRED` | The server accepts only post-quantum TLS and the program's TLS library is too old | Update the program, or ask the server admin |
| The program asks you to sign in with a browser, and the sign-in fails or is not found | It tries OAuth and the browser sign-in is switched off | Choose "API key", "Bearer token" or "no OAuth" in the program and paste a token, or ask the server admin to switch the browser sign-in on |
| The sign-in page says "This connection request is not valid" | The program is not registered, its registration is older than 7 days and was never used, or its return address is not on the list | Remove the connection in the program and add it again. For a new product, the server admin adds its return address (see the Agents guide) |
| The program is sent back with `invalid_request` | The program did not send PKCE (S256) | Use the program's dynamic or automatic OAuth mode |
| The connection stops after some weeks | No use for 60 days, or a person or an admin disconnected it | Connect again |
| The program connects but shows no tools, or says "SSE" | It uses an older transport | Set the transport to Streamable HTTP (see the notes for your program) |
| A tool is missing | The agent's permissions do not include it | Team settings > Agents > Permissions |

## For catalogs and tools

`GET https://<your-host>/api/mcp/server-card` returns the MCP Server Card of the server: the address, the transport and the header an agent needs. It is public and holds no secret.
