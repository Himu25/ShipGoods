<p align="center">
  <a href="https://shipgoods-web.onrender.com">
    <img src="client/public/brand/shipgoods.png" width="84" height="84" alt="ShipGoods home">
  </a>
</p>

<h1 align="center">ShipGoods</h1>

<p align="center">
  Book a vehicle for goods delivery in India, see the fare up front, and track the driver on a live map.
</p>

<p align="center">
  <strong><a href="https://shipgoods-web.onrender.com">Open the live app ↗</a></strong>
  &nbsp; · &nbsp; <a href="#try-a-booking">Try a booking</a>
  &nbsp; · &nbsp; <a href="#run-locally">Run locally</a>
  &nbsp; · &nbsp; <a href="#tests-and-deployment">Tests &amp; deployment</a>
</p>

<p align="center">Built by <a href="https://github.com/Himu25">Himanshu Singh</a></p>

## From pickup to delivery

I built ShipGoods around three questions a customer has before a pickup. **What will it cost? Where’s my driver? What if I need to change the pickup point?** The booking screen shows the quote, the map follows the driver, and phone support can move the pickup by up to 2 km.

| Who | What they can do |
| --- | --- |
| Customer | Choose a bike, car, truck, or bus. Book now or schedule a pickup, track the trip, and call support in Hindi or English. |
| Driver | Go online, see requests within 15 km, accept a job, and mark arrival, collection, and delivery. |
| Fleet admin | Assign drivers and vehicles, review trip performance, and follow up on support calls. |

## Try a booking

[Open ShipGoods](https://shipgoods-web.onrender.com) and create an account with your name, phone number, and password. Email is optional.

1. Choose **Book delivery**. Search for **Connaught Place, New Delhi** and **Karol Bagh, New Delhi** as the pickup and drop-off. Select each address from the suggestions.
2. Choose **Truck**, keep **As soon as possible**, and select **Book delivery**.
3. Review the route, distance, and fare. **Stop here if you only want to explore the live app.**

> [!IMPORTANT]
> **Confirm delivery** sends a real request on the live site. If a driver accepts, the booking stays live. For a practice trip, use a [local setup](#run-locally) with no drivers online.

### Follow a simulated driver

On your local instance, select **Confirm delivery**. While the screen says **Finding your driver**, choose **Try a demo driver** → **Start demo**. This stops the search for a real driver.

Watch the vehicle follow the blue route to pickup. Use **Trip details** to check the fare and travel time. You can select **End demo** at any point, or let the simulation finish after the driver waits at pickup. No goods are collected and no payment is taken.

## How it works

- **[Fare quotes](server/src/services/fare.js)** — The API calculates the fare from the route, vehicle type, and applicable surcharges. It signs the quote for 15 minutes and checks that the pickup, drop-off, and vehicle still match when the customer books.
- **[Live tracking](client/src/components/map/LiveLayers.jsx)** — I noticed the simulated truck cutting across corners between location updates. The [demo driver](server/src/services/demoDriver.js) now shares its road coordinates with the map. The marker follows each bend, and the blue line shows only the road ahead.
- **[Voice support](server/voice-agent/README.md)** — A customer can ask where the driver is, change the pickup, or cancel by phone. A change happens only when the caller reads out the one-time code shown in the app.

## Tech stack

| Layer | Technologies |
| --- | --- |
| Web | Next.js, React, Redux Toolkit, Tailwind CSS, Ant Design |
| API and authentication | Node.js, Express, JWT, bcrypt |
| Data and live updates | MongoDB, Mongoose, Redis, Socket.IO |
| Maps and routing | Leaflet, MapLibre GL JS, OpenFreeMap, Photon, OSRM, Google Maps Platform |
| Voice and payments | Sarvam AI, Stripe |
| CI and hosting | Docker, GitHub Actions, Render |

## Run locally

Use Git, Node.js with npm, MongoDB, and Redis. Node.js 22.12 or newer is recommended for the full test suite. The commands below use a macOS or Linux shell.

### 1. Install dependencies

```bash
git clone https://github.com/Himu25/ShipGoods.git
cd ShipGoods
npm ci --prefix server
npm ci --prefix client
cp -n server/.env.example server/.env
cp -n client/.env.example client/.env.local
```

### 2. Start the databases

The defaults use MongoDB on port `27017` and Redis on `6379`. If both services are already running, skip to configuration.

<details>
<summary>Start MongoDB and Redis with Docker</summary>

Run these commands from the repository root. The included Compose file provides Redis. MongoDB uses a separate container and a persistent volume.

```bash
docker run -d --name shipgoods-mongo -p 127.0.0.1:27017:27017 -v shipgoods-data:/data/db mongo:8
docker compose -f server/docker-compose.yaml up -d redis
```

On subsequent runs, use `docker start shipgoods-mongo` and repeat the Redis command.

</details>

### 3. Configure the app

Generate a secret and paste the output into `JWT_SECRET` in `server/.env`.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The booking page loads Stripe. Set `NEXT_PUBLIC_STRIPE_PUBLIC_KEY` in `client/.env.local` to a Stripe test publishable key. Keep all secret keys on the server.

<details>
<summary>Connection settings and optional integrations</summary>

| File | Configuration |
| --- | --- |
| [Server example](server/.env.example) | `MONGO_URI` and `REDIS_URL` point to the local databases. `PORT` defaults to `3000`. Set `CORS_ORIGIN` to the web app’s origin. |
| [Client example](client/.env.example) | `NEXT_PUBLIC_API_BASE_URL` and `NEXT_PUBLIC_SOCKET_URL` both point to `http://localhost:3000`. |
| Payments | Add the matching Stripe test secret as `STRIPE_SECRET_KEY` in `server/.env` to test payments. |
| Phone support | Follow the [Sarvam setup guide](server/voice-agent/README.md). The call button stays hidden until a support number is configured. |
| Maps and weather | Address search, tiles, and routes need internet access. Configure `GOOGLE_MAPS_API_KEY` for live traffic and phone pickup changes, and `WEATHER_API_KEY` for rain pricing. |

</details>

### 4. Start the API and web app

Run each command in a separate terminal from the repository root.

| Service | Command | Check |
| --- | --- | --- |
| API | `npm run dev --prefix server` | [Health check](http://localhost:3000/health) |
| Web | `npm run dev --prefix client -- --port 3001` | [Sign in](http://localhost:3001/login) |

The health check should report `true` for `ok`, `mongo`, and `redis`. Create a customer account to [try the booking flow](#try-a-booking).

<details>
<summary>Test the driver and admin views locally</summary>

Create two additional customer accounts. Verify that `server/.env` points to your local database. Replace the placeholders below with the two new phone numbers to change their roles.

```bash
cd server
node scripts/setRole.js admin "<admin-phone>"
node scripts/setRole.js driver "<driver-phone>" truck
cd ..
```

Sign out and back in. Open the driver account in a private window, select **Jobs** → **Go online**, and allow location access. Request a truck near the driver from the customer window, then accept the job in the driver window.

</details>

## Tests and deployment

Keep MongoDB and Redis running for the API tests. Stop the Next.js development server before building so both processes don’t write to the same `.next` directory.

```bash
npm test --prefix server
node --test client/test/*.mjs
npm run build --prefix client
```

[GitHub Actions](.github/workflows/ci.yml) runs the API tests, map tests, and web build on pull requests and pushes to `main`. The [Render configuration](render.yaml) waits for those checks to pass before deploying.
