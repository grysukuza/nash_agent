# Nash agent

A local worksheet for thinking through a decision the way a game theorist would. You name the players, their actions, what they know, and the payoffs. The app computes dominated strategies, best responses, and Nash equilibria, then recommends your action. A chat panel can talk through the same worksheet. It has to call that solver before it states an equilibrium.

The worksheet works with no API key. Chat needs a key.

## Run

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The prisoner’s dilemma is loaded first, so the result is visible before you enter your own decision.

The checked-in development and production start scripts bind to `127.0.0.1`. This is an
enforced local-app default, not an authentication system. If you deliberately expose the
app through a tunnel, reverse proxy, container, or multi-instance deployment, put real
authentication and a durable shared quota in front of it first.

## Chat

Put one of these in `.env.local` and restart the dev server:

```
OPENAI_API_KEY=...
# or
ANTHROPIC_API_KEY=...
```

If both are set, chat uses OpenAI unless `AI_PROVIDER=anthropic`. Optional model overrides: `OPENAI_MODEL`, `ANTHROPIC_MODEL`.

Chat accepts at most 64 KiB per request and 50 messages. The browser sends the 10 most
recent text-bearing messages and omits prior solver output, because the same worksheet is
solved again on every turn. The server accepts the worksheet shapes the UI can create
(2–4 players and 2–4 actions per player), uses an index-based outcome table to avoid prompt
expansion, caps the fully rendered model instructions at 32 KiB, samples large solver
result sets into at most 24 KiB, and caps the combined model context components at 64 KiB.
The final normalized call handed to a provider is also stopped above 72 KiB. Worksheet names are
limited to 200 characters and context fields to 2,000. A user chat entry is limited to
4,000 characters; any history text part is limited to 8,000 and the sent history to 24,000
characters total. The server validates complete text/solver message shapes. Remote file and
source parts are rejected before the AI SDK can fetch them. The server requires JSON,
rejects non-local browser origins, disables automatic model retries, and caps each model
step at 1,200 output tokens. It also admits at most 20 chat requests per minute across the
local process by default. Set
`NASH_CHAT_REQUESTS_PER_MINUTE` to an integer from 1 through 1000 to choose a different
local ceiling; invalid values fall back to 20. This in-memory ceiling limits accidental
or local misuse, but it is not a substitute for authenticated, durable admission control
in a remote or horizontally scaled deployment.

Equilibria come from the solver in `src/lib/game/solve.ts`, not from the model. `npm test` checks the prisoner’s dilemma, matching pennies, a coordination game, and a leader-follower game.
