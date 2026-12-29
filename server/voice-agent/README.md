# ShipGoods Support: the inbound voice agent

`prompt.md` is the agent's prompt. The agent itself is **ShipGoods Support** (`ShipGoods-S-8a09b54b-418c`) in the Sarvam workspace, saved as a draft.

## How a call works

1. The customer calls the Sarvam number. `start_call` sends their number to `POST /api/voice/inbound/start`.
2. The server finds the account and an accepted or arrived booking, and returns a session key, a status and the opening line. Anyone else hears why the line can't help, and the call ends.
3. Each question or action is a `POST /api/voice/inbound/tools/<name>` with that session key. It works for this call only.
4. When the call ends, Sarvam posts the transcript to `/api/voice/inbound/webhook`. The server checks it for false claims, invented amounts and skipped verification, and flags problems under Admin > Support.

Code: `src/services/voice/` (`calls.js` who may call, `tools.js` actions and guardrails, `checks.js` call review), `src/services/bookings.js` (cancel and pickup rules), `src/config/policies.js` (all limits).

## Going live

1. Deploy the API on a plan that doesn't sleep, with the variables from `.env.example`.
2. In Sarvam, finish KYC and rent a number (transfer to the driver needs a Vobiz number). Put it in `SARVAM_AGENT_PHONE_NUMBER`.
3. Add a workspace credential holding the value of `VOICE_START_SECRET`, and select it as **Bearer** auth on the `start_call` tool.
4. On `start_call`, check that `phone` is set to **User Identifier** and `interactionId` to **Interaction ID** (type `@` to pick them). Their internal names aren't documented, so a wrong one shows up as every caller being "not registered".
5. Create a signed webhook for finished calls to `https://<api>/api/voice/inbound/webhook`, and put its secret in `SARVAM_WEBHOOK_SECRET`.
6. Commit the agent as a version and create an inbound deployment on the number.
7. Call from your own registered phone and try: no booking, waiting for a driver, accepted, wrong code, cancel, next gate, a place more than 2 km away, driver transfer, and after collection.
8. Run the test suite "ShipGoods Support: rules and safety" in Sarvam.

To pause everything, pause the deployment. To switch off one action, add its name to `VOICE_DISABLED_TOOLS`.
