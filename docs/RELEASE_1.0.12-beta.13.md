# AgentsDock 1.0.12-beta.13

- Delete an open side chat from its tab. Clear beside Send empties the conversation and keeps the tab. Updating both the desktop app and the connected AgentsServer enables deletion.
- When deleting a main chat or a Codex side chat, choose whether to also remove its saved provider history. A Claude side chat shares its parent’s provider session, so deleting the side chat preserves that session.
- During a paired update, Settings shows each server once, reports what it is waiting for, and offers Force update while installation is waiting.
- An interrupted Codex context compaction has its own timeline status. Genuine failures can show the provider’s reason, including after reopening the chat when an old token count refers to a different thread.
- If the server returns HTTP 503 while sending a message, the composer keeps the draft and shows a single delivery notice. Manually retrying the same draft reuses its request ID.

This release pairs desktop and AgentsServer on the Beta channel. Windows installers are unsigned.
