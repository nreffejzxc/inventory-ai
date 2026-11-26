#!/usr/bin/env node
// Restart-safe local test MongoDB.
//
// This is the no-Docker fallback for hosts on which the pinned Compose service
// cannot run. It starts a real mongod on loopback with a persistent data
// directory, so `stop` and `start` (or a reboot) preserve the test database:
//
//   npm run test:mongo:start
//   npm run test:mongo:status
//   npm run test:mongo:stop
//   npm run test:mongo:restart
//
// The fixed target is 127.0.0.1:27018 / inventoryai_test_db. The defaults match
// the test connection used by the project; production and development
// databases are never selected. The binary is found from MONGOD_BIN, the
// mongodb-memory-server cache, or `mongod` on PATH. This script does not
// install or download a database.
//
// Data, log and pid files live under server/.local/mongodb-test (gitignored).
// The process is detached so it survives the terminal that started it. Only a
// pid file created by this script is ever stopped; an unknown listener on the
// port is reported, not killed.

import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(here, '..');
const stateRoot = path.join(serverRoot, '.local', 'mongodb-test');
const dataDir = path.join(stateRoot, 'data');
const logPath = path.join(stateRoot, 'mongod.log');
const pidPath = path.join(stateRoot, 'mongod.pid');

const HOST = '127.0.0.1';
const PORT = 27018;
const DATABASE = 'inventoryai_test_db';
const URI = `mongodb://${HOST}:${PORT}/${DATABASE}`;
const START_TIMEOUT_MS = 20_000;
const STOP_TIMEOUT_MS = 10_000;

const USAGE = `Restart-safe local test MongoDB on ${HOST}:${PORT}.

Usage:
  npm run test:mongo:start       start and wait until ${DATABASE} answers
  npm run test:mongo:status      show whether the managed process is running
  npm run test:mongo:stop        gracefully stop; the data directory is kept
  npm run test:mongo:restart     stop, then start with the same data
  npm run test:mongo:help        this text

Target:
  uri      ${URI}
  data     ${dataDir}
  binary   MONGOD_BIN, the mongodb-memory-server cache, or mongod on PATH

The data directory is persistent and gitignored. This command never selects the
development or production database and never clears data automatically.
`;

function fail(message) {
  console.error(`[test-mongo] ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPid() {
  try {
    const raw = readFileSync(pidPath, 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but this user cannot signal it. Treat it as
    // alive so this script never starts a second server over an unknown owner.
    return err?.code === 'EPERM';
  }
}

function canConnect(port, host = HOST, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

async function withConnection(run) {
  const connection = mongoose.createConnection(URI, {
    dbName: DATABASE,
    serverSelectionTimeoutMS: 2_000,
    connectTimeoutMS: 2_000,
    autoIndex: false,
    autoCreate: false,
  });
  try {
    await connection.asPromise();
    return await run(connection);
  } finally {
    await connection.close().catch(() => {});
  }
}

async function databaseAnswers() {
  try {
    return await withConnection(async (connection) => {
      await connection.db.admin().command({ ping: 1 });
      return connection.name === DATABASE;
    });
  } catch {
    return false;
  }
}

async function waitForDatabase(timeoutMs = START_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await databaseAnswers()) return true;
    await sleep(250);
  }
  return false;
}

async function waitForPortClosed(timeoutMs = STOP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await canConnect(PORT))) return true;
    await sleep(250);
  }
  return false;
}

async function waitForPidGone(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await sleep(100);
  }
  return !pidAlive(pid);
}

function checkMongo7(binary) {
  const probe = spawnSync(binary, ['--version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const output = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`;
  const version = output.match(/db version v?([0-9]+\.[0-9]+\.[0-9]+)/i)?.[1];
  if (probe.status !== 0 || !version) {
    fail(`could not read the MongoDB version from ${binary}. Nothing was started.`);
  }
  if (!version.startsWith('7.')) {
    fail(
      `found MongoDB ${version} at ${binary}; this project pins 7.x for the test database. ` +
        'Set MONGOD_BIN to a 7.x binary. Nothing was started.',
    );
  }
  return binary;
}

function findBinary() {
  const explicit = String(process.env.MONGOD_BIN || '').trim();
  if (explicit) {
    if (!existsSync(explicit)) fail(`MONGOD_BIN does not exist: ${explicit}`);
    return checkMongo7(explicit);
  }

  const cacheRoot = path.join(os.homedir(), '.cache', 'mongodb-binaries');
  if (existsSync(cacheRoot)) {
    const candidates = readdirSync(cacheRoot)
      .filter((name) => /^mongod(?:$|[-.])/i.test(name) && !/\.md5$/i.test(name))
      .map((name) => path.join(cacheRoot, name))
      .filter((file) => {
        try {
          return statSync(file).isFile();
        } catch {
          return false;
        }
      })
      .sort();
    if (candidates.length > 0) return checkMongo7(candidates.at(-1));
  }

  // A system installation is immediately usable. `--version` is the probe so a
  // non-executable PATH entry is rejected before a detached process is created.
  const probe = spawnSync('mongod', ['--version'], { stdio: 'ignore', windowsHide: true });
  if (probe.status === 0) return checkMongo7('mongod');

  fail(
    'no mongod binary found. Set MONGOD_BIN to a MongoDB 7 binary, install MongoDB, ' +
      `or use the Docker guide. Checked the cache at ${cacheRoot} and PATH.`,
  );
}

function logTail() {
  try {
    const fd = openSync(logPath, 'r');
    try {
      const size = statSync(logPath).size;
      const start = Math.max(0, size - 8 * 1024);
      const buffer = Buffer.alloc(size - start);
      readSync(fd, buffer, 0, buffer.length, start);
      return buffer
        .toString('utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-20)
        .join('\n');
    } finally {
      closeSync(fd);
    }
  } catch {
    return '(no log yet)';
  }
}

async function start() {
  const recordedPid = readPid();
  if (recordedPid && pidAlive(recordedPid)) {
    if (await databaseAnswers()) {
      console.log(`[test-mongo] already running pid=${recordedPid} uri=${URI}`);
      return;
    }
    fail(
      `pid ${recordedPid} is alive but ${DATABASE} is not answering. ` +
        `Inspect ${logPath} and stop it explicitly before starting again.`,
    );
  }
  if (recordedPid && !pidAlive(recordedPid)) {
    rmSync(pidPath, { force: true });
  }
  if (await canConnect(PORT)) {
    fail(
      `port ${PORT} is already in use by a process this script does not own. ` +
        'Stop that process or use its existing connection; no second server was started.',
    );
  }

  mkdirSync(dataDir, { recursive: true });
  const binary = findBinary();
  const logFd = openSync(logPath, 'a');
  let child;
  try {
    child = spawn(
      binary,
      ['--port', String(PORT), '--dbpath', dataDir, '--bind_ip', HOST, '--noauth'],
      {
        cwd: serverRoot,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
      },
    );
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
  } catch (err) {
    closeSync(logFd);
    fail(`could not start mongod: ${err?.message ?? err}`);
  }
  closeSync(logFd);
  if (!child.pid) fail('mongod started without a pid; inspect the log.');
  writeFileSync(pidPath, `${child.pid}\n`, 'utf8');
  child.unref();

  if (!(await waitForDatabase())) {
    if (pidAlive(child.pid)) {
      try {
        process.kill(child.pid);
      } catch {
        // The pid file remains so an operator can inspect the process.
      }
    }
    fail(
      `mongod pid ${child.pid} did not answer on ${URI} within ${START_TIMEOUT_MS}ms. ` +
        `Log tail:\n${logTail()}`,
    );
  }
  console.log(`[test-mongo] running pid=${child.pid} uri=${URI} data=${dataDir}`);
}

async function stop() {
  const recordedPid = readPid();
  if (!recordedPid) {
    if (await canConnect(PORT)) {
      fail(
        `port ${PORT} is in use but no pid file exists at ${pidPath}. ` +
          'This script refuses to stop an unmanaged process.',
      );
    }
    console.log(`[test-mongo] already stopped (no managed pid) data=${dataDir}`);
    return;
  }
  if (!pidAlive(recordedPid)) {
    if (await canConnect(PORT)) {
      fail(
        `stale pid ${recordedPid} is not alive but port ${PORT} is in use. ` +
          'No process was stopped; inspect the listener.',
      );
    }
    rmSync(pidPath, { force: true });
    console.log(`[test-mongo] cleared stale pid ${recordedPid}; already stopped`);
    return;
  }

  // Ask the server to shut down cleanly so WiredTiger closes its files. A
  // connection error is expected because the server closes the socket as part
  // of the shutdown command.
  if (await databaseAnswers()) {
    try {
      await withConnection((connection) =>
        connection.db.admin().command({ shutdown: 1, force: true }),
      );
    } catch {
      // Confirm below whether the port actually closed.
    }
  }
  let closed = await waitForPortClosed();
  if (!closed) {
    try {
      process.kill(recordedPid);
    } catch {
      // Fall through to the explicit failure below.
    }
    closed = await waitForPortClosed(5_000);
  }

  // A clean shutdown closes the listener before the WiredTiger process exits.
  // Give it a short window, then use the PID only as a fallback so the data is
  // not left held by a process that never released the port.
  if (pidAlive(recordedPid) && !(await waitForPidGone(recordedPid, 3_000))) {
    try {
      process.kill(recordedPid);
    } catch {
      // Confirm below.
    }
    await waitForPidGone(recordedPid, 2_000);
  }
  if (!closed || pidAlive(recordedPid)) {
    fail(
      `pid ${recordedPid} did not stop cleanly within ${STOP_TIMEOUT_MS}ms. ` +
        `The pid file was kept; inspect ${logPath}.`,
    );
  }
  rmSync(pidPath, { force: true });
  console.log(`[test-mongo] stopped pid=${recordedPid}; data kept at ${dataDir}`);
}

async function status() {
  const recordedPid = readPid();
  if (recordedPid && pidAlive(recordedPid)) {
    if (await databaseAnswers()) {
      console.log(`[test-mongo] running pid=${recordedPid} uri=${URI} data=${dataDir}`);
      return;
    }
    fail(`pid ${recordedPid} is alive but ${DATABASE} is not answering. Log: ${logPath}`);
  }
  if (await canConnect(PORT)) {
    fail(`port ${PORT} is in use without a managed pid file at ${pidPath}.`);
  }
  console.log(`[test-mongo] stopped (no managed process) data=${dataDir}`);
}

async function restart() {
  await stop();
  await start();
}

async function main() {
  const command = String(process.argv[2] || '').trim().toLowerCase();
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }
  if (command === 'start') return start();
  if (command === 'stop') return stop();
  if (command === 'status') return status();
  if (command === 'restart') return restart();
  fail(`unknown command "${command}". Use start, stop, status, restart or help.`);
}

main().catch((err) => {
  if (process.exitCode !== 1) {
    console.error(`[test-mongo] ${err?.message ?? err}`);
    process.exitCode = 1;
  }
});
