# Outage reporter

This project watches the Kyiv power outage schedule for one group. It posts to a Telegram channel when the schedule or the DTEK warning changes. GitHub Actions runs the check every 5 minutes.

## Setup

1. In Telegram, open @BotFather, send `/newbot` and keep the token private.
2. Create a channel.
3. Add the bot to the channel as an admin with permission to post messages.
4. Find the chat id. For a public channel, the chat id is `@channelname`. For a private channel, post a message in the channel. Then run this in Bash, paste the token and find `chat.id` (it starts with `-100`):

   ```bash
   read -rsp "Token: " TOKEN; echo
   curl -s "https://api.telegram.org/bot$TOKEN/getUpdates"
   unset TOKEN
   ```

5. Push this folder to a public GitHub repository, to the `main` branch.
6. Set the group and the secrets. Run these commands in the folder. The last two commands prompt for the value.

   ```bash
   gh variable set OUTAGE_GROUP --body 37.1
   gh secret set TELEGRAM_BOT_TOKEN
   gh secret set TELEGRAM_CHAT_ID
   ```

7. Start the workflow once and check the channel:

   ```bash
   gh workflow run check.yml
   ```

## Local use

A dry run prints the current schedule. It sends nothing and does not write `state.json`. It needs Node.js 20 or later.

```powershell
$env:OUTAGE_GROUP = "37.1"
node check.mjs --dry-run
```

Run the tests:

```bash
node --test
```

## Data source

The data comes from [uapowerguardkit/outage-data-ua](https://github.com/uapowerguardkit/outage-data-ua) (MIT license).

## Limits

- GitHub can delay or skip scheduled runs.
- GitHub disables schedules in a public repository after 60 days without repository activity.
- The project depends on a third-party mirror of the DTEK data.
- `state.json` is public and reveals the group.
- The schedule does not confirm the real power state.
