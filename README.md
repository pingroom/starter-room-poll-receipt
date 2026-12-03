# Room poll receipt with PingRoom

Ask one multiple-choice question in a private PingRoom room, then save its outcome and an observed vote tally. This starter uses the published `@pingroom/sdk` **0.9.0** to create one options-only poll with `resolution_policy: 'all'`.

The receipt separates the **stored terminal outcome** from the **live tally observed at a particular time**. A poll's stored answer does not change, but its tally can shrink after account deletion. A later tally never replaces the stored winner or turns a recorded tie into a winner. The starter records preferences; it performs no downstream action.

## Try it offline

Choose **Use this template**, clone your copy and use Node.js 22 or newer on macOS or Linux:

```sh
npm ci
npm test
npm run demo
```

The demo shows a selected outcome with a later changed tally, a tie, and recovery after a lost creation response. Tests and demos use the real pinned SDK with local mock transports. They need no credentials or network after installation, send no live pings, and remove temporary state. Live phone delivery is not tested. Dependencies and GitHub Actions are pinned; `.npmrc` requests a 14-day minimum release age where npm supports it.

## Prepare and connect

```sh
cp examples/poll.json poll.json
cp config.example.json config.json
npm run connect
npm run inspect
```

Install [PingRoom](https://pingroom.io/i), sign in and use a **standard private room** containing your connected account and at least one other human. Approve the printed pairing link and grant access to that room. The connection needs `pingroom:rooms:read`, `pingroom:questions:ask` and access to the room; normal sending permissions and quotas apply.

Verify the owner and robot shown by `inspect` against the app. Set `config.json`:

```json
{
  "expectedOwnerId": "THE_VERIFIED_OWNER_UUID",
  "roomLabel": "Planning team"
}
```

The label is display context, not proof of room identity. Before creation, code checks the active connection's owner against `expectedOwnerId`, pins its exact agent UUID, and checks the private room's membership. Every later Question must match that asking agent and the original room, request, options, hashes and lifetime. Legacy connection replies without an agent UUID are refused.

The connected owner **does not vote** in a room poll. Other eligible members each vote once. The server may close a poll after all still-eligible voters respond, or at its deadline if any votes exist; no-vote expiry remains an expired outcome. Membership changes and blocks can affect who still holds the poll open. Server processing may occur after the nominal deadline. This starter does not infer a quorum or a complete electorate.

Pairing writes ignored `.pingroom/credentials.json`. A complete `PINGROOM_TOKEN` and `PINGROOM_ROOM` environment pair overrides it; a partial pair is rejected. For an existing credential, copy `.env.example` to `.env` and fill both fields. Do not borrow another registration's token to resume a poll. Pairing alone sends no poll.

## Define the poll

Edit `poll.json` before starting:

```json
{
  "pollId": "team-demo-topic",
  "title": "Choose the next demo",
  "prompt": "Which fictional workshop should we prepare next?",
  "options": [
    { "value": "gardens", "label": "Garden sensors" },
    { "value": "weather", "label": "Weather station" }
  ]
}
```

- `pollId`: 1–40 characters, lowercase letter first, then lowercase letters, digits, `_` or `-`.
- `title`: 1–40 UTF-16 units; `prompt`: 1–400. Both must be single-line visible text without surrounding whitespace.
- `options`: exactly 2–4 ordered objects. Values follow the ID alphabet, up to 12 characters; `constructor`, `prototype` and `__proto__` are reserved. Labels allow 1–32 UTF-16 units. Values must be unique; labels must be unique ignoring case.
- `roomLabel`: 1–60 visible UTF-16 units. The lifetime is fixed at 15 minutes.

There is no implicit Approve, Deny or Unknown button. Include a neutral option yourself if appropriate. No option value authorizes execution. Duplicate JSON keys, extra fields, negative zero, invalid Unicode and ambiguous numbers are rejected. Keep the input and configuration unchanged for the whole session.

## Run and read the receipt

```sh
npm run preview
npm start
npm start
npm run status
npm run export
```

`preview` shows the exact prompt/options locally and needs no credential. The first `start` creates the poll. Later `start` calls read the same pending Question once; they do not wait continuously. After a terminal outcome, `start` returns the saved receipt without a network request.

| Command | Result |
| --- | --- |
| `npm run status` | Read saved state offline. |
| `npm run report` | Save the local view to `.poll/report.json`. |
| `npm run refresh` | Read the known poll again and update its observed tally. Preserve the original terminal outcome and its first observation time. |
| `npm run export` | Atomically write `.poll/receipt.json`, including pending or failed diagnostics. No credential is needed. |

A receipt contains the input and policy hashes, bound owner/agent, room, attempt and Question IDs, `outcome`, and `liveTally.observedAt`. The live tally has the original `audienceCount` (not the current electorate), current `responseCount`, per-option counts, and up to 100 recent sampled responses. Identity may be redacted to `null`; display names and avatars are not retained. The sample is not a voter roster, and its length is not the exact response count. This starter supports an original audience of 1–1000 and refuses larger replies.

`outcome.classification` is `selected`, `tie`, `expired`, `cancelled` or `demoted`. `complete` and exit 0 mean an answered poll was recorded, including a tie. They do not mean unanimity, quorum, approval or permission to act. An answered poll with a null stored answer is a tie even if its later tally has a single leader.

If the server falls back to a single-member `first`/`direct` Question, the starter retains its exact ID and reports `demoted`. It does not treat the individual answer as a room result or create a replacement poll. Initial setup refuses a room with only the owner; membership can still change after that check.

| Exit | Meaning |
| --- | --- |
| `0` | Answered poll recorded, or successful setup/preview/inspection. |
| `1` | Invalid input, inconsistent remote evidence, unsupported response or operational failure. |
| `2` | Expired, cancelled or demoted diagnostic. |
| `3` | Pending, ready, not started or interrupted. |
| `4` | Creation uncertain; no automatic resend. |

These status exits also apply to offline status/report/export. A failed refresh leaves the prior snapshot intact, including its original observation time.

## Recover an uncertain creation

Creation intent is stored before the POST. A lost response, abort or write failure can leave uncertainty; rerunning never sends another poll automatically.

```sh
npm run status
npm run find-id
npm run recover -- EXACT_QUESTION_UUID
```

`find-id` searches a bounded recent window and returns only candidates matching the saved request, correlation ID, agent and room. An empty result does not prove that creation failed. `recover` reads the supplied exact ID and verifies it before attaching it. It sends no new Question. Keep the original input, credential and `.poll/` state while investigating. Never delete state merely to retry; inspect the app and resolve the original poll first.

A lost pairing response is similarly blocked by `.pingroom/pairing.json`. Reuse a saved valid pairing link. Resolve or revoke any uncertain registration in Connected Agents before deliberately starting a new setup.

## Adapt it

Use a dispatcher or planning job to write `poll.json`. Review `preview`, then invoke `start` at the chosen workflow step. Consume `outcome` for the recorded collective choice and `liveTally` only as an observation. Any downstream action needs its own explicit policy and authorization in application code. The sample has no deployment or external action handler.

`src/model.js` exposes input, tally and Question validators; `src/engine.js` exposes `step`, `localReport` and `exportReceipt`. `step` accepts an injected SDK client, clock and storage directory for integration tests. Each directory represents one immutable session. To start unrelated work, use a fresh template copy or provide a distinct private directory from your own adapter, after resolving any uncertain prior session.

Keep credentials and state private. `poll.json`, `config.json`, `.env*`, `.pingroom/` and `.poll/` are ignored. Files use mode `0600`, directories `0700`; writes are atomic and a process lock prevents concurrent local writers. Input is bounded to 64 KiB, API replies to 512 KiB, and output to 1 MiB. Network requests have a five-second deadline, explicit endpoint allowlisting, refused redirects and strict JSON parsing. These local protections do not provide server compare-and-swap or tamper-proof receipts.

The full prompt, option labels/values, room label, poll ID, hashes and attempt ID go to PingRoom. Reports can contain member UUIDs, so share them deliberately. No crawling, external messaging, deployment or live test is performed by the demo.

Poll behavior follows the published [SDK poll contract](https://github.com/pingroom/sdk#polls-everyone-in-the-room-votes). The runtime remains pinned to 0.9.0; current repository documentation may describe features newer than that release.
