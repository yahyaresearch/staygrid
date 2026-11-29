# Architecture Overview

## Half-Open Date Intervals
All room assignments store `[start_date, end_date)` with exclusive checkout dates so a departing guest and arriving guest on the same calendar date never falsely collide.

## Channel Manager Idempotency
Inbound OTA notifications store a unique `event_id` and SHA-256 payload digest in `ota_webhook_events` so network retries return the recorded confirmation outcome without duplicating bookings.

