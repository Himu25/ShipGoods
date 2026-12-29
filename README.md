# ShipGoods

I’m [Himanshu Singh](https://github.com/Himu25). I built ShipGoods to make booking a vehicle for goods in India as straightforward as booking a cab. You choose what you need, from a bike to a truck, see the fare up front, and follow the driver all the way to your pickup.

**[Open ShipGoods](https://shipgoods-web.onrender.com) · [Watch my walkthrough on Google Drive](https://drive.google.com/file/d/1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g/view?usp=sharing) · [Run locally](#run-locally)**

[![ShipGoods demo showing a booking in Delhi and a driver approaching the pickup on the map](docs/demo/shipgoods-live-tracking.gif)](https://drive.google.com/file/d/1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g/view?usp=sharing)

*Click the preview to watch the walkthrough. I recorded this Delhi trip on an earlier version of ShipGoods. The [demo steps below](#try-the-demo) match the current app.*

## What I built

- **For customers** — Check the fare, book now or schedule a pickup, track the driver, and call support in Hindi or English to check the driver’s location or move the pickup point.
- **For drivers** — Go online, receive nearby requests, accept a trip, and update its status from arrival to delivery.
- **For fleet admins** — Assign vehicles to drivers, review completed trips, and follow up on support calls.

One detail I spent time on was how the vehicle takes a turn. In the first version of the demo, the truck sometimes cut across a block because the browser drew a straight line between GPS updates. I changed the [demo driver](server/src/services/demoDriver.js) and the [map](client/src/components/map/LiveLayers.jsx) to share the same road coordinates. Now the truck follows each bend, and the blue line gets shorter as it approaches you.

## Try the demo

For a practice run, I recommend using a fresh [local setup](#run-locally) with no drivers online.

> **On the live site, Confirm ride sends a real request.** You can switch to the demo only while the app is looking for a driver. If a driver accepts first, the booking stays live.

1. Sign up with your name, phone number, and password. Email is optional. Log in with your phone number.
2. Open **Book delivery**. Try **Connaught Place, New Delhi** for pickup and **Karol Bagh, New Delhi** for drop-off. Choose a suggestion for each address.
3. Select **Truck** and leave pickup set to **As soon as possible**. Select **Book ride**, review the route and fare, then select **Confirm ride**.
4. Under **Finding your driver**, choose **Try a demo driver** → **Start demo**. This stops the search for a real driver.
5. Follow the truck on the map. Open **Trip details** for the fare, distance, duration, and stops. The small **Demo** badge confirms you’re watching a simulation.
6. Choose **End demo** at any time, or wait for the truck to arrive and finish its pickup wait. The demo shows the quoted fare without collecting goods or charging you.

## Tech stack

| Part of ShipGoods | What I used |
| --- | --- |
| Web app | Next.js, React, Redux Toolkit, Tailwind CSS, Ant Design |
| API and sign-in | Node.js, Express, JWT, bcrypt |
| Bookings and fleet data | MongoDB, Mongoose |
| Live locations and booking updates | Socket.IO, WebSockets, Redis |
| Address search, maps, and routes | Photon, Leaflet, MapLibre GL JS, OpenFreeMap, OSRM, Google Maps Platform |
| Voice support and payments | Sarvam AI, Stripe |
| Deployment | Docker, Render |

## Run locally

I use two terminals, one for the Express API and one for Next.js. You’ll need Git, Node.js with npm, MongoDB, and Redis. The API requires Node.js 20 or newer. The commands below use a macOS or Linux shell. You can skip Docker if you already have both databases running.

### 1. Get the code and install dependencies

```bash
git clone https://github.com/Himu25/ShipGoods.git
cd ShipGoods
npm ci --prefix server
npm ci --prefix client
cp -n server/.env.example server/.env
cp -n client/.env.example client/.env.local
```

### 2. Start MongoDB and Redis

If MongoDB and Redis already listen on local ports `27017` and `6379`, skip this step. Otherwise, start Docker and run these commands from the repository root. I use the project’s Compose file for Redis and a separate container for MongoDB.

```bash
docker run -d --name shipgoods-mongo -p 127.0.0.1:27017:27017 -v shipgoods-data:/data/db mongo:8
docker compose -f server/docker-compose.yaml up -d redis
```

On later runs, use `docker start shipgoods-mongo` and repeat the Redis command.

### 3. Configure the app

Generate a local secret and paste the output into `JWT_SECRET` in `server/.env`, replacing the example value.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

These are the local defaults in the example files. Update them if you use different ports or hosted databases.

| File | Settings |
| --- | --- |
| [server/.env](server/.env.example) | `MONGO_URI=mongodb://127.0.0.1:27017/shipgoods`, `REDIS_URL=redis://127.0.0.1:6379`, `PORT=3000`, `CORS_ORIGIN=http://localhost:3001` |
| [client/.env.local](client/.env.example) | `NEXT_PUBLIC_API_BASE_URL=http://localhost:3000`, `NEXT_PUBLIC_SOCKET_URL=http://localhost:3000` |

The booking page loads Stripe when it opens. Set `NEXT_PUBLIC_STRIPE_PUBLIC_KEY` in the client to a Stripe test publishable key. To test payments, put the matching `STRIPE_SECRET_KEY` in the server file. Keep secret keys out of the client and Git.

For phone support, follow my [Sarvam setup guide](server/voice-agent/README.md). The call button stays hidden until you configure the support number. Address search, map tiles, and road routing need internet access.

### 4. Start both apps

Run each command in a separate terminal from the `ShipGoods` directory.

**Terminal 1 — API**

```bash
npm run dev --prefix server
```

Check [localhost:3000/health](http://localhost:3000/health). When both databases are connected, `ok`, `mongo`, and `redis` should all be `true`.

**Terminal 2 — web app**

```bash
npm run dev --prefix client -- --port 3001
```

Open [localhost:3001/login](http://localhost:3001/login), create a customer account, and [try the demo](#try-the-demo). You don’t need to create a driver first.

<details>
<summary>Try the driver and admin views locally</summary>

Create two more accounts through the sign-up form. Check that `server/.env` points to your **local** database. From the repository root, replace the placeholders below with the two new phone numbers. Each command changes the role of that account.

```bash
cd server
node scripts/setRole.js admin "<admin-phone>"
node scripts/setRole.js driver "<driver-phone>" truck
cd ..
```

Sign out and back in after changing roles. To try both sides of a booking, open the driver account in a private window, choose **Jobs** → **Go online**, and allow location access. In the customer window, request a truck near the driver and accept the request from the driver window.

</details>

### 5. Run the tests

Keep local MongoDB and Redis running. Run both commands from the repository root. For the map tests, use Node.js 22.12 or newer.

```bash
npm test --prefix server
node --test client/test/roadGlide.test.mjs
```

If Next.js reports a missing file under `.next/server`, stop the web app and restart it. Run only one Next.js server or build at a time in the same `client` directory.
