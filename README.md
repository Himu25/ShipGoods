# ShipGoods

ShipGoods is a goods transport app I built. You pick a pickup and a drop point, choose a vehicle, see the fare up front, and a nearby driver takes the job. After that you can watch the vehicle drive towards you on the map. A few minutes before it arrives, a voice agent calls you in Hindi to say the driver is close, and it can answer questions about the trip while it's on the line.

There are three roles: customers who book, drivers who take jobs, and admins who manage the fleet.

## Try it

- Web app: https://shipgoods-web.onrender.com
- API: https://shipgoods-api.onrender.com ([health check](https://shipgoods-api.onrender.com/health))

Both are on Render's free plan. If nobody has used them for a while, the first request can take around 30 seconds while they wake up.

### Booking and live tracking

![Booking and live tracking](docs/demo/shipgoods-live-tracking.gif)

The full video is in [`docs/demo/shipgoods-live-tracking.mp4`](docs/demo/shipgoods-live-tracking.mp4) (1 min 20 s). I recorded it in Chrome on the real app with demo mode on. The customer logs in at Connaught Place, sees six drivers nearby, picks Karol Bagh as the drop, gets the road route and fare, and taps Request to Pick. The customer's demo driver accepts, and the tracking screen follows the vehicle along the actual roads to the pickup. The route line shrinks behind it as it goes.

| Booking map with nearby drivers | Live tracking |
|---|---|
| ![Booking map](docs/demo/booking-map.jpg) | ![Live tracking](docs/demo/live-tracking.jpg) |

![Production login](docs/demo/production-login.jpg)

### A real pickup call

This is the transcript of a real call from the voice agent, Ritu, to a customer whose driver was on the way (31 Oct 2026, 2 min 18 s). Every number she says came from the app's live tools during the call. The tool used is in brackets.

| Time | Speaker | Said |
|---|---|---|
| 0:00 | Ritu | नमस्ते, मैं शिपगुड्स से रितु बात कर रही हूँ। आपके ड्राइवर महेश करीब दस मिनट में पहुँच जाएँगे, गाड़ी नंबर डी एल एक सी, बारह चौंतीस है। |
| 0:28 | Customer | तो अभी गाड़ी कहाँ पे है? |
| 0:32 | Ritu | ड्राइवर अभी काला कैफ़े के पास हैं और आपके पिकअप पॉइंट से सवा किलोमीटर दूर हैं। (driver_location) |
| 0:53 | Customer | गाड़ी कौन सी है? |
| 0:56 | Ritu | आपकी बुकिंग के लिए Tata Ace truck आ रहा है। (booking_details) |
| 0:59 | Customer | कितना सामान ले जा सकता हूँ, वेट? |
| 1:06 | Ritu | Tata Ace truck में करीब सात सौ पचास किलो तक का सामान ले जा सकते हैं। (pickup_policy) |
| 1:42 | Customer | कार कहाँ पे है, डिस्टेंस में? |
| 1:46 | Ritu | ड्राइवर अभी द इम्पीरियल के पास हैं, नौ सौ मीटर दूर, आपकी तरफ ही आ रहे हैं। (driver_location) |
| 1:55 | Customer | कितना टाइम लगेगा? |
| 1:57 | Ritu | करीब पाँच मिनट में, रात आठ बजकर पच्चीस मिनट तक पहुँच जाएँगे। (trip_info, with Google live traffic) |
| 2:08 | Ritu | ठीक है, महेश जी आठ बजकर पच्चीस मिनट तक पहुँच जाएँगे, अपना सामान तैयार रखियेगा। धन्यवाद! (ends the call) |

## What it does

**Customers** book a trip by choosing pickup, drop and vehicle type (truck, car, motorcycle or bus). The fare is worked out before booking from distance, vehicle type and demand. Trips can also be scheduled for a later date and time.

Once a driver accepts, the customer follows them on a Leaflet map with OpenFreeMap vector tiles, which need no API key. The vehicle moves smoothly between GPS updates and turns with the road, and only the road still ahead of it is drawn.

**Drivers** get booking requests with the job details. After accepting they see the pickup and drop, and they move the job along: on the way to pickup, goods collected, delivered.

**Admins** manage vehicles and drivers and get basic analytics: trips completed, average trip time and per-driver numbers.

## The pickup call

Shortly before the driver reaches the pickup, ShipGoods calls the customer once, in Hindi or Hinglish, using a [Sarvam](https://www.sarvam.ai/) voice agent. The agent's whole setup (prompt, voice, settings and tools) lives in [`server/sarvam-agent/`](server/sarvam-agent/), so it can be rebuilt in any Sarvam workspace.

When it calls: when the driver's ETA to pickup drops to 6 minutes or less. The ETA comes from Google Routes with live traffic, falling back to OSRM. If there's no ETA at all, it uses a 2 km straight-line distance instead. If a driver accepts while already that close, the call goes out straight away.

How often: once per booking. If the customer doesn't pick up, it tries once more about a minute later. There's no call when the driver actually arrives (within 30 m). The booking is just marked "arrived" and the app shows a notification. Cancelled bookings never get a call.

### How a call works

1. Every live location update from a driver goes through `server/src/services/voice/arrivalDetector.js`. When the rule above is met, it creates a `VoiceCall` record and asks Sarvam's Instant Outbound API (`services/sarvam/outbound.js`) to dial the customer. It passes `callId`, `bookingId`, `driverName`, `vehicleNo` and `etaMinutes` to the agent.
2. Sarvam handles the call itself: the phone line, speech-to-text, the LLM and text-to-speech. When the agent needs live data or has to do something, it calls these endpoints in `server/src/routes/sarvamTools.js`. Each one checks the `X-ShipGoods-Tool-Secret` header and only works for a call that's currently active.

   | Endpoint | What it gives the agent |
   |---|---|
   | `POST /api/voice/tools/trip-info` | ETA and arrival time, distance, average speed, traffic and delay, driver's first name, vehicle number and type. Never the customer's phone number. |
   | `POST /api/voice/tools/traffic-info` | Google live traffic on the driver's road: how bad it is, minutes now vs usual, the delay, the main road, how much of the route is slow or jammed |
   | `POST /api/voice/tools/driver-location` | Nearest landmark and other places around the driver, area and road, distance, direction, and whether they're getting closer or stopped |
   | `POST /api/voice/tools/booking-details` | Pickup and drop, fare, payment, vehicle, schedule, and pickup-to-drop time with traffic |
   | `POST /api/voice/tools/find-vehicle` | The landmark next to the vehicle, for when the customer is outside and can't spot it |
   | `POST /api/voice/tools/pickup-note` | Sends the customer's instruction (gate number, floor, no lift...) to the driver's app |
   | `POST /api/voice/tools/notify-driver` | One of `coming_down`, `need_five_minutes`, `need_help`, `call_me`, `urgent`, shown as a toast in the driver app |
   | `POST /api/voice/tools/pickup-policy` | Answers from `server/knowledge/pickup-faq.md` |

   Distances and number plates come back already written as spoken Hindi ("सवा किलोमीटर", "डी एल एक सी, बारह चौंतीस"). Without that, the voice reads them out character by character and it sounds robotic.
3. When the call ends, Sarvam posts to `POST /api/voice/sarvam-webhook`. The `VoiceCall` is marked completed, missed or failed, with the duration and transcript, and a missed call gets its one retry.

### The in-app call

The same call also rings inside the app, at the same time as the phone. The customer can answer whichever one they notice first. The in-app version is a browser voice agent (`server/src/services/voiceAgent/`). Sarvam's `sarvam-105b-conversations` model does the talking and tool calling, Groq is an optional backup, and Sarvam text-to-speech does the voice.

If the customer answers the phone, the in-app ring goes away. If they talk in the app instead, the unanswered phone call isn't retried. When a phone call isn't possible (Sarvam isn't set up, the customer has no phone number, or Sarvam rejects the request), the app rings on its own.

### Settings

These go in `server/.env`:

- `VOICE_CALLS_ENABLED=true` turns the feature on.
- Sarvam: `SARVAM_API_KEY`, `SARVAM_ORG_ID`, `SARVAM_WORKSPACE_ID`, `SARVAM_APP_ID`, `SARVAM_APP_VERSION`, `SARVAM_CONNECTION_ID`, `SARVAM_AGENT_PHONE_NUMBER`, `SARVAM_TOOL_SECRET`.
- `PUBLIC_BASE_URL` is this server's public URL, so Sarvam can reach the tools. An ngrok or cloudflared tunnel works for local testing.
- `VOICE_ALLOWED_NUMBERS` (optional) is a comma-separated list of numbers verified in Sarvam. A customer whose account phone is on the list gets called on that number.
- `VOICE_TEST_NUMBER` (optional) is where every other call goes while testing. If the allow-list is set and there's no test number, other customers only get the in-app ring.
- `GOOGLE_MAPS_API_KEY` is for live traffic.
- To tune the timing: `PICKUP_CALL_ETA_MINUTES`, `PICKUP_CALL_DISTANCE_METERS`, `PICKUP_CALL_RETRY_AFTER_MS`.

To try a call without a real booking, `npm run test-call` (in `server/`) rings a verified number for a fake booking. On a deployed server, `POST /api/voice/test-call` with the `X-ShipGoods-Tool-Secret` header (and optionally `{"phone": "+91..."}`) does the same thing. It also drives the fake driver towards the pickup during the call, so the tools return a real, changing ETA.

## How it's built

The API is stateless, so you can run several copies behind a load balancer.

- **MongoDB** holds users, drivers, vehicles, bookings and call records. A 2dsphere index on `Driver.currentLocation` is what makes the "drivers near me" search fast.
- **Redis** holds anything short-lived or shared between instances: live driver positions (with a TTL), which driver is sending updates to which customer, active trips, the lock that keeps it to one call per booking, rate limits on routing and ETA lookups and on location writes to Mongo, and the in-app agent's chat history.
- **Socket.IO** with the Redis adapter carries live tracking, booking updates and the in-app call signalling. Every socket is authenticated with the user's JWT, and messages go to rooms (`user:<id>`, `driver:<id>`) rather than being broadcast to everyone. Clients connect over WebSocket only, so the load balancer doesn't need sticky sessions.
- **Kubernetes** manifests are in `server/infra/k8s`: 3 replicas, secrets from a Secret, and `/health` for readiness and liveness probes.

## Running it locally

You'll need Node, MongoDB (local or Atlas) and Redis.

```bash
git clone https://github.com/Himu25/ShipGoods.git
cd ShipGoods
```

Backend. Copy `server/.env.example` to `server/.env` and fill it in, then:

```bash
cd server
npm install
docker-compose up -d     # starts Redis (and redis-commander); MongoDB isn't in here
npm run dev
```

Frontend. Copy `client/.env.example` to `client/.env.local`, then:

```bash
cd client
npm install
npm run dev
```

`server/.env` and `client/.env.local` hold the real keys and are deliberately not in git. You only need the Sarvam, Groq and Google Maps keys for the pickup call. Everything else works without them.

Drivers with an assigned vehicle can go online from Jobs and share their current location. The booking map checks for available vehicles within 15 km of pickup. Old seed locations and demo vehicles are excluded. Grey map markers indicate approximate last-known areas for offline vehicles active within the past 24 hours. Offline markers omit driver identifiers and vehicle models. A request can wait up to 15 minutes for a matching driver to come online, or until the scheduled pickup time if sooner. Drivers see offers in Jobs after sharing GPS. Customers can cancel while waiting. The historical demo video above used a simulated fleet.

## Deploying

The API is built as a Docker image (`server/Dockerfile`). It runs as a non-root user and has a `/health` check. It needs MongoDB (Atlas M0 is enough) and Redis (Upstash or Redis Cloud). `render.yaml` deploys it as a Render web service, and Socket.IO works fine over Render's WebSocket support.

Set `CORS_ORIGIN` to the frontend's URL and `PUBLIC_BASE_URL` to the API's URL, since Sarvam calls `/api/voice/*` there.

## Older demo video

There's also an older, longer walkthrough of the whole app on Google Drive:

[![ShipGoods demo](https://drive.google.com/thumbnail?id=1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g&sz=w1000)](https://drive.google.com/file/d/1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g/view?usp=sharing)

## Contributing

Issues and pull requests are welcome.


## Testing a request with offline drivers

The automated test runs with local MongoDB and Redis. It verifies that a reconnecting driver can see and accept a waiting request and that cancelled and expired offers stay out of the list.

```sh
node --test server/test/auth.test.js
```

For a manual test, run these commands from the repository root in separate terminals. Stop any other Next dev server using the same client directory first. The test API uses a fresh local database, disables calls and omits payment routes. Stopping the test API discards the test database.

```sh
node server/scripts/offlineBookingTest.js
```

```sh
cd client
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3010 NEXT_PUBLIC_SOCKET_URL=http://127.0.0.1:3010 npm run dev -- --hostname 127.0.0.1 --port 3011
```

1. Open http://127.0.0.1:3011 in a normal window. Sign in as the test customer with `+12025550170` and `LocalRide15`.
2. Choose your current location for pickup, select a drop-off and choose Truck. Select Book ride, then Confirm ride.
3. In a private window open the same URL. Sign in as a test driver with `+12025550171` and `LocalRide15`. Select Jobs → Go online and allow location access. Accept the offer and check the customer window.
4. To test cancellation, send another request while drivers are offline and cancel it before a driver goes online.

The five test drivers start offline with last activity near Robertsganj. To position their initial activity elsewhere, pass latitude and longitude to the API script. Going online always uses the device’s GPS. The pickup must be within 15 km of that location.
