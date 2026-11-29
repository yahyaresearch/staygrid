# staygrid

Hotel Property Management System (PMS) core featuring half-open interval room allocation, greedy split-stay stitching, dynamic yield pricing with floor-rate clamps, corporate/guest folio routing, and idempotent OTA webhook ingestion.

## Running Tests

```bash
npm test
```

## Containerized Verification

```bash
docker build -t staygrid-test .
docker run --rm staygrid-test
```

