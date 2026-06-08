---
name: Bot handler guard pattern
description: How ADMIN_CHAT_ID guards work across multiple bot.on() blocks
---

## Pattern

Every handler checks ADMIN_CHAT_ID at top of handler body:
```ts
if (msg.chat.id.toString() !== ADMIN_CHAT_ID) return;
```
For callback_query: `query.from.id.toString() !== ADMIN_CHAT_ID`

Multiple `bot.on("message")` and `bot.on("callback_query")` blocks are fine — node-telegram-bot-api fires ALL registered handlers, each returns early if not admin. Each functional area (gitpush wizard, vercel wizard) has its own message handler block that returns early if state is "idle".

**Why:** Centralized middleware would be cleaner but the library doesn't support middleware; per-handler guards are the pattern established in this codebase.
