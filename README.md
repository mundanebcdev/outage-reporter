# Outage reporter

This project watches the Kyiv power outage schedule for one group. It posts to a Telegram channel when the schedule or the DTEK warning changes. It also posts a reminder 10 minutes before an outage. GitHub Actions is set to run the check every 5 minutes.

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

8. Add an external timer, for example cron-job.org, because GitHub can delay its own schedule for a long time. Every 5 minutes, send a `POST` request with the body `{"ref":"main"}` to this address:

   ```text
   https://api.github.com/repos/<owner>/<repo>/actions/workflows/check.yml/dispatches
   ```

   Use the header `Authorization: Bearer <token>`. Create a fine-grained GitHub token for this repository only, with **Actions** set to **Read and write**.

## Reminders

1. Each check looks for an outage that starts in the next 20 minutes. It takes one start per check, the earliest one that has no reminder yet.
2. The check saves that start in `state.json` and passes it to the `remind` job.
3. The job waits until 10 minutes before the start. Then it reads the schedule again.
4. It posts only if an outage still starts at that time. If less than 10 minutes are left, it posts at once with the real number of minutes.

An outage that continues past midnight gets one reminder. Possible outages get a reminder too.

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

- GitHub can delay or skip scheduled runs. The external timer stops when its GitHub token expires.
- A reminder is missed if no check starts in the 20 minutes before the outage.
- A reminder is missed if the `remind` job fails. There is no retry.
- Planned times can be wrong during an emergency notice.
- Reminder times can be off by one hour on the two nights when the clocks change.
- GitHub disables schedules in a public repository after 60 days without repository activity.
- The project depends on a third-party mirror of the DTEK data.
- `state.json` is public and reveals the group.
- The schedule does not confirm the real power state.
