# ShipGoods support policy

Words in double braces are filled in from src/config/policies.js.

## Cancel booking, cancellation fee, radd
Cancelling is free any time before the driver arrives, and for the first {{waitMinutes}} minutes after the driver arrives. If the driver has waited longer than that, the fee is {{cancelFee}} rupees. A booking can't be cancelled once the driver has collected the goods.

## Change pickup location, address change, gate
The pickup can be changed only once for each booking, up to {{pickupChangeKm}} kilometres from where it was booked, for example to another gate, any time before the driver arrives. The new place is checked on Google Maps and the fare is recalculated for the new distance. The drop-off can't be changed on a call.

## Refund, money back, paisa wapas
Payment is taken in the app only after delivery, so before the goods are collected there is normally nothing to refund. If the customer has a refund problem with an earlier trip, record a callback and our team will review it. Never promise a refund, an amount or a date.

## Payment, card, cash, UPI
Payment is by card in the ShipGoods app after delivery. Payment is never taken on a call, and no one from ShipGoods asks for an OTP, card number or PIN.

## Fare, price, charges, kiraya
The fare depends on the vehicle and the road distance: {{fares}}. Night trips from 11 PM to 5 AM add {{nightPercent}} percent, rain adds {{rainPercent}} percent, and trips over 100 kilometres add {{longPercent}} percent. The fare is shown before booking.

## Toll, toll tax, road tax, FASTag
The fare in the app does not include toll. For the toll on the current trip, use toll_estimate.

## Weight, capacity, vehicle size, vajan
As a guide, a motorcycle carries about 20 kilos, a car about 200 kilos, and a mini truck about 750 kilos. For anything heavier, book a larger vehicle in the app.

## Waiting time at pickup, intezaar
The driver waits {{waitMinutes}} minutes at the pickup. If no one responds after that, the driver may cancel and a {{cancelFee}} rupee fee applies. Please keep the goods packed and ready.

## What can be shipped, allowed items
Household goods, parcels, furniture and similar items. Cash, jewellery, illegal items, and anything flammable or dangerous are not allowed.

## Loading help, helper, labour
The driver is not required to load goods. For heavy or many items, please arrange someone to help.
