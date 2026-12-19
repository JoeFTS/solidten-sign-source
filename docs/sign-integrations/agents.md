# Agents (MCP)

An agent is a program that prepares documents for you: Claude Code, Cursor, or a bot of your own. Solid Ten Sign gives agents their own endpoint, `https://<your-host>/api/mcp`, that speaks the Model Context Protocol (MCP, Streamable HTTP).

The rule: **agents prepare, people send and sign.** The endpoint has no tool that sends a document for signature and no tool that signs. An agent makes a draft and gives you a review link. You open the draft in Solid Ten Sign, check it, and press Send.

## What an agent can do

| Permission | Default | Tools | What they do |
| --- | --- | --- | --- |
| Read | on | `list_templates`, `list_envelopes`, `get_status`, `get_audit_trail`, `get_events`, `download_signed` | Lists, status, audit trail, recent events, links to the signed PDF and certificate |
| Prepare drafts | on | `draft_from_template`, `draft_from_pdf`, `set_recipients_and_fields`, `request_send_approval` | Makes a draft, sets recipients and fields on a draft, emails you the review link |
| Send reminders | off | `send_reminder` | Sends the signing email again for a document a person already sent |
| Cancel documents | off | `cancel_envelope` | Cancels a document that is out for signature. This cannot be undone |

An agent sees only the tools of its permissions. The server checks the permission again on each call.

What an agent cannot do, with any permission:

- Send a document for signature, or sign.
- Change a document that is not a draft.
- Change a template.
- Use the REST API (`/api/v1`, `/api/v2`) or the web app. An agent token works on `/api/mcp` only, and a team API token does not work on `/api/mcp`.
- Reach a document of another team.
- Read the text of a PDF, a signing link, or a recipient's signing token. Tools return titles, recipients, fields, status and audit events only. This limits what a hostile document can tell your agent to do.

## Add an agent

1. Open **Team settings > Agents**. You must be a team admin or manager.
2. Press **Add agent**. Give it the name of the program ("Claude Code", "Cursor"). The audit trail shows this name.
3. Pick the permissions. Leave reminders and cancel off unless the agent needs them.
4. Copy the token. Solid Ten Sign shows it once and stores only a hash of it.

Use one token for each agent. To stop an agent, press **Revoke**: the token stops at once.

An agent acts for the person who made its token. That person is on every audit row together with the agent. The token stops when that person leaves the team or is disabled.

## Connect a client

After you add an agent, the app asks which program you connect and shows the complete text to paste. **How to connect** on the Agents page shows the same steps later. [Connect an agent program](./agent-clients.md) lists every program we know: coding agents, Hermes, OpenClaw, Grok, Meta Muse, Claude, automation tools and agent SDKs.

The token goes in the `Authorization` header. A program that cannot set that header can send the bare token in a header named `X-Api-Key`.

Claude Code:

```sh
claude mcp add --transport http solid-ten-sign https://<your-host>/api/mcp \
  --header "Authorization: Bearer agt_..."
```

Cursor (`~/.cursor/mcp.json`) and other clients that read an `mcpServers` file:

```json
{
  "mcpServers": {
    "solid-ten-sign": {
      "url": "https://<your-host>/api/mcp",
      "headers": { "Authorization": "Bearer agt_..." }
    }
  }
}
```

Keep the token out of files that go into git. Most clients can read it from an environment variable.

The endpoint is stateless and answers with JSON. It needs no session and keeps no stream open.

## Send a PDF to make a draft

The server does not fetch a PDF from a URL. The agent sends the file itself, in one of two ways:

- Upload first, for files up to the server's upload limit:

  ```sh
  curl -X POST "https://<your-host>/api/mcp/upload?fileName=agreement.pdf" \
    -H "Authorization: Bearer agt_..." \
    -H "Content-Type: application/pdf" \
    --data-binary @agreement.pdf
  ```

  The answer holds an `uploadId`. Give it to `draft_from_pdf`. Only the person behind the token that uploaded the file can use the id.

- Or pass `pdfBase64` to `draft_from_pdf`, for a small file (under 3 MB).

If field detection is set up on the server and switched on for the team, `draft_from_pdf` proposes fields. If not, it makes the draft without fields and says so (`fieldDetection.status`).

## Download signed files

`download_signed` returns links, not file content, and only for a completed document. Fetch each link with the same `Authorization` header.

## The audit trail

Each audit row written by an agent names the agent and its token number, next to the person the agent acts for. The document's log page and the audit log PDF show it. When an agent asks for review, the trail gets the row "Agent ... asked you to review and send the document". The row for Send names only the person who sent.

## Server settings

| Variable | Meaning |
| --- | --- |
| `NEXT_PRIVATE_ST_AGENT_MCP_ENABLED` | `true` switches the endpoint on. Without it `/api/mcp` answers 404 and tokens do not work. The Agents page stays visible |
| `NEXT_PRIVATE_ST_AGENT_MCP_REQUIRE_PQ_TLS` | `true` refuses an agent connection that did not use a post-quantum TLS key exchange |
| `NEXT_PRIVATE_ST_AGENT_OAUTH_ENABLED` | `true` switches the browser sign-in on. It needs the endpoint switched on. Without it the sign-in addresses answer 404 |
| `NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS` | Extra return addresses for the browser sign-in, separated by spaces or commas |

### Browser sign-in

With the browser sign-in on, a program needs no token. It opens Solid Ten Sign, a person signs in and presses Allow, and the program gets a connection. Any member of a team can connect an assistant for themselves. The steps for each product are in [Connect an agent program](agent-clients.md#browser-sign-in).

A connection is an agent like one made with a token. It has the same tools and the same limits: it prepares drafts, and a person sends and signs. It acts as the person who pressed Allow, in the one team that person picked. It shows on the Agents page as "Connected by sign-in", and the audit trail names it.

- **Permissions.** Read and Prepare drafts are the default. Only a person who manages the team can add Send reminders or Cancel documents, and they are never ticked in advance, whatever the program asks for. The role is read at each request: when that person stops managing the team, the assistant keeps Read and Prepare drafts only. A team admin cannot add the two permissions to the assistant of a plain member. The same rule holds for agents made with a token.
- **Confirmation.** Allow needs a sign-in not older than 10 minutes, and the authenticator code if the account uses one.
- **Ending it.** The person disconnects under Security > Connected assistants. A team admin revokes on the Agents page. The program can give the connection back. A connection also ends when the person leaves the team, and after 60 days without use.
- **Return addresses.** After Allow, the browser goes back to the program with a one-time code. Solid Ten Sign sends that code only to a program on the person's own computer (`http://localhost`, `http://127.0.0.1`) or to an address on a fixed list of known products (Claude, ChatGPT, Gemini Enterprise, Microsoft 365 Copilot, VS Code, Cursor, Perplexity, Mistral). Any other address is refused. To allow one more product, add its exact return address to `NEXT_PRIVATE_ST_AGENT_OAUTH_REDIRECT_URIS`. An entry is an exact `https://` address, or a prefix that ends in `/*`; after a prefix only plain path segments are accepted (no query, no `%`, no `..`).
- **Not in the list on purpose.** A Copilot Studio connector has its own return address, `https://global.consent.azure-apim.net/redirect/<your connector>`, and any organisation can make one. Add the exact address of your own connector to the setting above. The Gemini app goes through Google's relay (`https://oauth-redirect.googleusercontent.com/r/<id>`), which any Google Cloud project can use, so it is left out for the same reason: add the exact address that Gemini shows.
- **The name on the page.** A program names itself when it registers, and a stranger can register any name. For a known product the page, the Agents page and the audit trail therefore show the name of the product that the return address belongs to (for example "ChatGPT"), and the page adds the self-given name as a note when it differs. Only a program on the person's own computer, or one whose address the server admin added, shows its own name.
- **What is stored.** Codes, access tokens, refresh tokens and client secrets are random values. The server stores only SHA-512 hashes of them. There is no signing key and no public-key algorithm, so the post-quantum reasoning for agent tokens holds here too.
- **Lifetimes.** A code works once, for 2 minutes. An access token works for 1 hour. A refresh token works for 60 days after its last use. For a program without a client secret the refresh token is replaced at each use, and the access token it replaces stops within a minute; a second use of an old refresh token, after a minute, ends the connection. A program that proves itself with a client secret at each use keeps one refresh token. A replaced refresh token is remembered until its 60 days end (the newest 2,000 for each connection), so a copy that is used later ends the connection.
- **Standards.** OAuth 2.1 authorization code with PKCE (S256 only), dynamic client registration (RFC 7591), metadata (RFC 8414 and RFC 9728), the `iss` parameter (RFC 9207), revocation (RFC 7009). Client ID metadata documents are not supported.

One risk stays with the person, and no return-address list removes it: every hosted assistant is shared by all its users, so someone can start a connection in their own account there and send the sign-in link to a team member. If that member presses Allow, the other person's assistant can read and prepare that member's documents. The page says so in plain words ("If another person sent you a link to this page, press Cancel"), names the product and where the browser goes next, and asks for the confirmation above. Such an assistant cannot send or sign in any case, and the member or an admin can end it at once. For each new connection Solid Ten Sign also sends the person an email that names the product, the team, the permissions and where the browser went, with a link to Security settings to end it. The email follows the team's email settings. Tell your team this rule when you switch the sign-in on.

With `NEXT_PRIVATE_ST_AGENT_MCP_REQUIRE_PQ_TLS` on, the token and registration addresses apply the same rule. Hosted products with an older TLS library then fail; test each one.

### Post-quantum key exchange

An agent token is 256 random bits and the server stores a SHA-512 hash of it. No public-key algorithm is involved, so a quantum computer gains nothing against the token itself. The part that needs post-quantum protection is the TLS connection that carries the token and the documents.

Solid Ten Sign runs behind a TLS proxy, so the proxy must tell the app which key exchange a connection used. With nginx:

```nginx
location /api/mcp {
    proxy_set_header X-ST-TLS-Group $ssl_curve;
    # ... the usual proxy settings
}
```

`proxy_set_header` replaces a header of the same name from the client. That is required: without it a client could claim a group it did not use. Do not switch the rule on if any path reaches the app without passing this proxy.

With the rule on, the app accepts a hybrid or pure ML-KEM group (for example `X25519MLKEM768`) and answers 403 `AGENT_PQ_TLS_REQUIRED` to any other. A client needs a recent TLS library: OpenSSL 3.5 or later, or a current Node.js, Go, or browser engine. Test each of your agents before you switch the rule on.

### Discovery

`GET /api/mcp/server-card` returns the MCP Server Card of the server: the address, the transport and the header an agent needs. It is public (no token) and holds no secret, no team data and no tool list. It is served only when the endpoint is switched on.

Programs that run in a browser can call `/api/mcp` from any origin. The endpoint reads no cookie, so a web page gets nothing without a token.

The endpoint speaks the MCP protocol versions up to 2025-11-25. A program built for the newer 2026-07-28 version falls back to the handshake of the older versions.

## Limits

- 120 requests a minute for each address, plus the organisation's API limit.
- Browser sign-in: 20 registrations an hour and 60 token requests a minute for each address. A registration that is never used is removed after 7 days.
- `request_send_approval` sends at most one email an hour for each draft.
- `get_events` keeps events for 30 days.
- Agents work with documents made in the current editor (envelopes, version 2). Documents that use a qualified or advanced signature provider are read-only for agents.
