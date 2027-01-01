# AgentsDock 1.0.15-beta.4

You can use multiple accounts for the same provider on one AgentsServer. Open My Agents, choose your provider and add an account. Select that account when you create a chat. The chat keeps its account and model list when you switch chats or restart the server.

Codex, Claude Code, Cursor and OpenCode support named native sign-ins and custom API connections on compatible CLIs. Gemini supports named API connections. For native sign-in, run the command shown for the account on the machine running AgentsServer.

In an isolated desktop run, overlapping Codex chats used separate local API endpoints and credentials. Claude Code also returned separate answers through two local Anthropic-compatible endpoints. Two OpenCode chats used separate native profiles with a free hosted model and returned the expected answer for each chat. These checks used disposable profiles. Paid provider sign-ins remain unverified.

This beta pairs the desktop app with AgentsServer. Windows installers are unsigned.

## Verification

Build 1290 passed packaging checks on macOS, Windows x64, Linux x64 and Linux ARM64. The universal Mac app is signed and notarized.

An offscreen Electron session ran the signed Mac app’s code against the matched signed server. Two overlapping Codex chats received answers from their selected local endpoints. A rejected key produced an error for its account. The server restored three named chats and one default chat across a process restart. The macOS and Linux CLI tests exercised the signed npm packages.

The hosted Mac upgrade rehearsals covered beta 1.0.15-beta.3, stable 1.0.14 and the legacy updater. Recovery ran on macOS and Linux. [macOS upgrade and recovery](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53086303618) · [Linux rollback](https://github.com/ZhengyiLuo/AgentsDock/actions/runs/53085473751)

The hosted update fixtures used idle providers and empty native histories. They did not exercise an active provider turn during upgrade, interactive first-time pairing, optional dependency choices, sign-out or reboot. Native Windows upgrades remain unverified.
