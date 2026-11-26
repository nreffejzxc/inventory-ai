# 20. Local MongoDB with Docker

Optional. Use this to run database tests or the browser E2E without the cloud database.
Normal development and production use MongoDB Atlas; nothing in the app requires Docker.

**Docker is not available on this host (checked 2026-11-25).** Use **Option B** below instead: it
starts a real MongoDB 7 process on **`127.0.0.1:27018`** with a persistent, gitignored test data
directory. Option A remains the shared Compose path for hosts that do have Docker.

CI starts the same pinned `mongo:7.0.48` image as a service container, and the `compose-mongo`
job boots this exact file on every pull request as a required check, so the laptop and CI use
the same database version and the file cannot drift unnoticed. Dependabot tracks 7.0 patch
releases weekly; a major upgrade stays a deliberate change.

## Before you start

- Docker Desktop installed and running. Check with `docker version` — it must print a
  **Server** section. Docker is not installed on this laptop as of 2026-11-19.
- The repository at `C:/Users/jeffe/inventory-ai`.

## Start the database

```bash
cd C:/Users/jeffe/inventory-ai
docker compose up -d mongo
docker compose ps          # wait until STATUS says "healthy"
```

## Point the backend at it

Edit `server/.env` and set:

```bash
MONGODB_URI=mongodb://127.0.0.1:27017
```

The test guards still select `inventoryai_test_db`; they refuse development and
production databases. Keep the Atlas URI for normal app work, and do not use this
setting in production.

## Run the tests

```bash
cd C:/Users/jeffe/inventory-ai/server
npm test
npm run test:webauthn-e2e     # also needs Chrome
```

## Stop or reset

```bash
docker compose down           # stop; keeps data
docker compose down -v        # ⚠️ stop and delete the local container's data
```

`down -v` affects only this Docker volume. It cannot reach Atlas.

## Option B — no Docker: persistent test MongoDB on 27018

This path uses the same MongoDB 7 artifact as the tests, but runs it directly, so its **data**
survives a terminal exit and a reboot. The process itself does not survive a reboot; run
`npm run test:mongo:start` again after the machine restarts. It does not download or install
anything. It looks for a binary in `MONGOD_BIN`, then the `mongodb-memory-server` cache
(`~/.cache/mongodb-binaries`), then `mongod` on `PATH`; it refuses a non-7.x binary.

From `server/`:

```bash
npm run test:mongo:start     # start and wait for inventoryai_test_db to answer
npm run test:mongo:status    # show the pid, URI and data directory
```

The fixed target is:

```text
mongodb://127.0.0.1:27018/inventoryai_test_db
```

Data, log and pid files live under `server/.local/mongodb-test/`; that directory is gitignored.
Starting again while it is running is safe. `start` never clears data:

```bash
# Run the database-backed suite against the persistent instance
MONGODB_URI=mongodb://127.0.0.1:27018 MONGODB_DB_NAME=inventoryai_test_db npm run test:db

# Stop (keeps the data), then start again on the same files
npm run test:mongo:stop
npm run test:mongo:start

# Or do both in one command
npm run test:mongo:restart
```

`stop` asks MongoDB to shut down cleanly; it never stops an unmanaged listener on 27018. If the
cached binary is removed, install MongoDB 7 or set `MONGOD_BIN` to the executable. This path never
selects the development or production database; the tests additionally refuse anything other than
`inventoryai_test_db`.

## If it does not work

| Symptom | Cause and fix |
| --- | --- |
| `docker: command not found` | Docker Desktop is not installed, or its terminal is not open. Use Option B instead. |
| Port 27017 is already in use | Another MongoDB is running. Stop it, or change the host port in `compose.yaml` and in `MONGODB_URI`. |
| Port 27018 is already in use | Another test MongoDB is running. Use `npm run test:mongo:status`; the script refuses to kill a listener it did not start. |
| `no mongod binary found` | Install MongoDB 7, set `MONGOD_BIN`, or use Option A. Nothing was started. |
| Tests still use Atlas | `server/.env` or the shell still exports the old `MONGODB_URI`. |
| `ps` never says `healthy` | Read `docker compose logs mongo`; the port conflict above is the usual cause. |
