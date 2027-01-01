# AgentsDock 1.0.15-beta.4

You can use multiple accounts for the same provider on one AgentsServer. Open My Agents, choose your provider and add an account. Select that account when you create a chat. The chat keeps its account and model list when you switch chats or restart the server.

Codex, Claude Code, Cursor and OpenCode support named native sign-ins and custom API connections on compatible CLIs. Gemini supports named API connections. For native sign-in, run the command shown for the account on the machine running AgentsServer.

In an isolated desktop run, overlapping Codex chats used separate local API endpoints and credentials. Claude Code also returned separate answers through two local Anthropic-compatible endpoints. Two OpenCode chats used separate native profiles with a free hosted model and returned the expected answer for each chat. These checks used disposable profiles. Paid provider sign-ins remain unverified.

This beta pairs the desktop app with AgentsServer. Windows installers are unsigned.
