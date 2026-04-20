# Phoenix Local Stack

Self-hosted [Arize Phoenix](https://arize.com/phoenix) for chanakya observability.

## Quick start

```bash
cd ops/phoenix
docker compose up -d
```

Open **http://localhost:6006** in your browser.

Then in another terminal:

```bash
chanakya observe
```

Chanakya will ship all existing runs to Phoenix and watch for new ones.

## Ports

| Port | Protocol | Purpose |
|------|----------|---------|
| 6006 | HTTP | Phoenix UI + OTLP HTTP ingestion |
| 4317 | gRPC | OTLP gRPC ingestion |

## Custom endpoint

If you run Phoenix elsewhere:

```bash
PHOENIX_OTLP_ENDPOINT=http://my-phoenix:6006/v1/traces chanakya observe
# or
chanakya observe --endpoint http://my-phoenix:6006/v1/traces
```

## Persistent data

Traces are stored in the `phoenix-data` Docker volume. To reset:

```bash
docker compose down -v
```
