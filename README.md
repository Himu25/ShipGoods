# ShipGoods

[Watch the project walkthrough on Google Drive](https://drive.google.com/file/d/1o1PXLE25EkY2OdbgKqukt6VLeV8kNX3g/view?usp=sharing)

## About the project

ShipGoods is a web app for booking and tracking goods deliveries in India. Customers choose a vehicle, see the fare before booking, and track their driver on a live map. They can book an immediate pickup or schedule one for later.

Drivers accept nearby requests and update the delivery status from pickup to drop-off. Fleet admins manage drivers and vehicles and review trip performance. Customers can also call an AI support agent in Hindi or English to check the driver’s location, change the pickup point, or cancel a booking.

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | Next.js, React, Redux Toolkit, Tailwind CSS, Ant Design |
| Backend and authentication | Node.js, Express, JWT, bcrypt |
| Data storage | MongoDB, Mongoose, Redis |
| Live tracking | Socket.IO, WebSockets, Socket.IO Redis adapter |
| Maps and routing | Leaflet, MapLibre GL JS, OpenFreeMap, OSRM, Google Maps Platform |
| Voice support | Sarvam AI |
| Payments | Stripe |
| Deployment | Docker, Render |

## Try the demo

**Confirm ride sends a real booking request.** The demo is available only while an immediate pickup is waiting for a driver. If a real driver accepts first, the booking stays live. To preview the app without sending a request, use the Google Drive video above.

1. [Open ShipGoods](https://shipgoods-web.onrender.com) and sign in or create a customer account with your phone number and password.
2. Select **Book delivery**, choose pickup and drop-off locations in India, and select a vehicle. Leave the pickup time set to **As soon as possible**.
3. Select **Book ride**, review the route and fare, then select **Confirm ride**.
4. On **Finding your driver**, select **Try a demo driver** and then **Start demo**. This stops the real driver search.
5. Watch the simulated vehicle follow the blue route to your pickup. Open **Trip details** to see the quoted fare, distance, duration, and delivery stops.
6. Select **End demo** to stop tracking, or let the demo finish after the driver arrives and waits at pickup. No goods are collected and no payment is taken in demo mode.
