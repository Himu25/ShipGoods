# ShipGoods

ShipGoods is a goods transport app I built. You pick a pickup and a drop point, choose a vehicle, see the fare up front, and a nearby driver takes the job. After that you can watch the vehicle drive towards you on the map.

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

## What it does

**Customers** book a trip by choosing pickup, drop and vehicle type (truck, car, motorcycle or bus). The fare is worked out before booking from distance, vehicle type and demand. Trips can also be scheduled for a later date and time.

Once a driver accepts, the customer follows them on a Leaflet map with OpenFreeMap vector tiles, which need no API key. The vehicle moves smoothly between GPS updates and turns with the road, and only the road still ahead of it is drawn.

**Drivers** get booking requests with the job details. After accepting they see the pickup and drop, and they move the job along: on the way to pickup, goods collected, delivered.

**Admins** manage vehicles and drivers and get basic analytics: trips completed, average trip time and per-driver numbers.

## Support by phone

Once a driver accepts, and until the goods are collected, the tracking page shows a **Call support** button. An AI agent on [Sarvam](https://www.sarvam.ai/) answers in Hindi or English. It can say where the driver is, the ETA, number plate, weight limit and fare, connect the customer to the driver, cancel the booking, or move the pickup by up to 2 km after checking the place on Google Maps.

The server enforces the rules, not the prompt: who may call and when, the support code, the fee, the distance limit, and a separate yes before any change. Admins see callbacks and calls that need review under **Support**. Setup steps are in [`server/voice-agent/README.md`](server/voice-agent/README.md).

Cancelling is free until the driver has arrived and waited 5 minutes; after that a ₹50 fee applies.

## How it's built

The API is stateless, so you can run several copies behind a load balancer.

- **MongoDB** holds users, drivers, vehicles and bookings. A 2dsphere index on `Driver.currentLocation` is what makes the "drivers near me" search fast.
- **Redis** holds anything short-lived or shared between instances: live driver positions (with a TTL), which driver is sending updates to which customer, active trips, and rate limits on location writes to Mongo.
- **Socket.IO** with the Redis adapter carries live tracking and booking updates. Every socket is authenticated with the user's JWT, and messages go to rooms (`user:<id>`, `driver:<id>`) rather than being broadcast to everyone. Clients connect over WebSocket only, so the load balancer doesn't need sticky sessions.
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

`server/.env` and `client/.env.local` hold the real keys and are deliberately not in git.

Drivers with an assigned vehicle can go online from Jobs and share their current location. The booking map checks for available vehicles within 15 km of pickup. Old seed locations and demo vehicles are excluded. Grey map markers indicate approximate last-known areas for offline vehicles active within the past 24 hours. Offline markers omit driver identifiers and vehicle models. A request can wait up to 5 minutes for a matching driver to come online, or until the scheduled pickup time if sooner. Drivers see offers in Jobs after sharing GPS. Customers can cancel while waiting. The historical demo video above used a simulated fleet.

## Deploying

The API is built as a Docker image (`server/Dockerfile`). It runs as a non-root user and has a `/health` check. It needs MongoDB (Atlas M0 is enough) and Redis (Upstash or Redis Cloud). `render.yaml` deploys it as a Render web service, and Socket.IO works fine over Render's WebSocket support.

Set `CORS_ORIGIN` to the frontend's URL.

## Older demo video

There's also an older, longer walkthrough of the whole app on Google Drive:

[![ShipGoods demo](https://drive.google.com/thumbnail?id=1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g&sz=w1000)](https://drive.google.com/file/d/1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g/view?usp=sharing)

## Contributing

Issues and pull requests are welcome.


## Testing a request with offline drivers

The automated test runs with local MongoDB and Redis. It verifies that a reconnecting driver can see and accept a waiting request and that cancelled and expired offers stay out of the list.

```sh
npm test --prefix server
```

For a manual test, run these commands from the repository root in separate terminals. Stop any other Next dev server using the same client directory first. The test API uses a fresh local database, omits payment routes. Stopping the test API discards the test database.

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
