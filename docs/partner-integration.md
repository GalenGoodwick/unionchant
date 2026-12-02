# Unity Chant in your community app

Unity Chant is a hosted service. Your app keeps its own members and sign-in; Unity Chant runs
the decision. Your members never make a Unity Chant account: your server vouches for them.

There are two ways a chant decides. You pick one per chant:

| | `classic` — pure democratic | `fast` — Factory Chant |
|---|---|---|
| How | Ideas compete in cells of 5; everyone in a tier votes together; winners advance tier by tier | People take a table, spend 10 points, lock in, and go straight to the next table. Nobody waits for a group, and tiers overlap |
| Pace | Hours to weeks, people come and go | Minutes, people in the room (or online at the same time) |
| Who moves it | The facilitator, or goals | The facilitator opens voting and can advance a tier. If they go quiet for longer than a window you set (60 min by default), anyone present can |
| Good for | Big, slow, open questions | A meeting, an assembly, an event |

## 1. Set up once

1. Make a Unity Chant account and an API key: **Settings → API keys** (`uc_ak_…`). Keep it on your server.
2. Register your app as a community:

   ```bash
   curl -X POST https://unionchant.vercel.app/api/embed/setup \
     -H "Authorization: Bearer uc_ak_…" -H "Content-Type: application/json" \
     -d '{"name": "Riverside Tenants", "origin": "https://your-app.example"}'
   ```

   You get back `communitySlug` and `pluginSecret`. **The secret can sign in any of your members, so keep it
   on your server.** Only the account that registered the origin can read it back.

3. Optional webhooks: `POST /api/v1/integrations` with `{ name, webhookUrl, events: [...] }` → save the
   returned `secret`.

```bash
npm install @unitychant/sdk   # or copy packages/sdk/src/partner.ts: it needs only node:crypto
```

## 2. Make a chant

```ts
import { UnityChant } from '@unitychant/sdk'
const uc = new UnityChant({ apiKey: process.env.UC_API_KEY! })

const chant = await uc.createChant({
  question: 'Where should the summer potluck be?',
  chantMode: 'fast',          // or 'classic'
  ideaGoal: 0,                // fast: 0 = no goal, the facilitator opens voting; N = voting opens at N ideas
  facWindowMinutes: 60,       // fast: how long the facilitator may go quiet (0 = never)
  communityId: '<your community id>',
  communityOnly: true,        // only your members can see it and take part
})
```

The key's owner is the chant's creator and facilitator. Your server can run a fast chant with the
same key: `POST /api/deliberations/{id}/fast` with `Authorization: Bearer uc_ak_…` and
`{ "action": "close" }` (start voting) or `{ "action": "advance" }` (advance the tier). To make a
member a facilitator, use `{ "action": "facilitate", "target": "<their Unity Chant user id>" }`.
There's no button on the screen for that yet.

## 3. Show it to a member

On your server, for the member who is looking:

```ts
import { signMemberToken, embedUrl } from '@unitychant/sdk'

const token = signMemberToken({ userId: member.id, username: member.displayName, imageUrl: member.avatar }, process.env.UC_PLUGIN_SECRET!)
const src = embedUrl({ communitySlug: 'riverside-tenants', chantId: chant.id, memberToken: token })
```

```html
<iframe src="{src}" style="width:100%;height:720px;border:0" allow="clipboard-write"></iframe>
```

The token lasts 4 hours. The first time a member opens a chant, Unity Chant makes a quiet account for
them, tied to your community and your `userId`. The screen picks the right process by itself.

## 4. Hear what happens

Each event is signed with your integration's secret. Read the **raw** body:

```ts
import { verifyWebhook } from '@unitychant/sdk'

app.post('/uc-hook', express.raw({ type: 'application/json' }), (req, res) => {
  const hook = verifyWebhook(req.body, req.get('X-UC-Signature'), process.env.UC_WEBHOOK_SECRET!)
  if (!hook) return res.sendStatus(401)
  if (hook.event === 'winner_declared') announce(hook.data.deliberationId, hook.data.winnerText)
  res.sendStatus(200)
})
```

Events: `idea_submitted`, `vote_cast`, `tier_complete` (classic), `winner_declared`. Each one carries
`deliberationId`, and fast chants also carry `chantMode: 'fast'`. You only receive events for chants
your account created or that sit in a community you own or admin.

## Limits to know

- A fast chant keeps its whole state in one row, and writers queue on it. It has been tested at 100
  people pressing at once, and a 12-person chant from ideas to an answer.
- The fast screen is a first version. The wildcard (rewriting the 5th place together), the map of
  every group, and "your trail of tables" are still to come.
- Classic chants also have a v1 API for agents (`/api/v1/chants/...`). Fast chants are driven through
  the screen (or `POST /api/deliberations/{id}/fast` with a member's embed token).
