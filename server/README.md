# Live Collaboration server

One [Bun](https://bun.sh) file without dependencies: `index.ts` (it shares `ops.ts` and `protocol.ts` with the app).
It puts everyone's edits in one order, saves each one in SQLite before confirming it, and passes it on. Audio goes
straight between the app and the bucket with signed links; it never passes through this process.

## Run it locally

```bash
bun server/index.ts                                   # port 8790, data in ./data, audio on disk
ARKANE_COLLAB_URL=http://localhost:8790 npm run dev   # an app that uses it
```

In the browser version, set `localStorage['arkane.collab.server']` instead.

## Codes, passwords and deleting

* The **code** (16 letters and numbers) is the project's lasting address. Leaving never deletes anything.
* A **password** is optional and set when the project is shared. The server keeps only an argon2id hash. The host's computer
  keeps the password itself (in the app's local storage), so the host can look it up.
* Whoever gets in receives the project's `token`. The app remembers it, so the password is asked once per computer. It also
  signs file requests. The host has a `hostKey`: it opens the project without the password.
* `POST /delete` `{ code, hostKey }` removes a project and its audio. It is refused while anyone has the project open.
* Wrong codes, passwords and host keys count towards one limit: 15 per minute and address.

## Where it runs

Railway project **arkanedaw** (Amsterdam): function `collab`, volume `sessions` at `/data`, bucket `audio`. The app's
default address is `DEFAULT_SERVER` in `src/renderer/src/collab/session.ts`.

To deploy a change, bundle it and replace the function's source code with the result:

```bash
bun build server/index.ts --target=bun --minify --outfile=/tmp/collab.js
```

`/health` answers with `build`, the first 16 characters of the running file's SHA-256 (without spaces or line breaks at
its ends). Compare it with your bundle:

```bash
printf %s "$(cat /tmp/collab.js)" | sha256sum | cut -c1-16
```

A deploy interrupts sessions for about 20 seconds. The apps keep working, reconnect by themselves and send what was
edited meanwhile. **Run exactly one replica**: one process owns all sessions.

If a change to the messages or ops makes old apps incompatible, raise `PROTOCOL` in `protocol.ts`. Old versions are then
told to update, so release the app at the same time.

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | Port | 8790 |
| `DATA_DIR` | Folder of the database (on the volume) | the volume, else `./data` |
| `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Bucket (on Railway: references to `audio`) | none: audio on disk |
| `S3_URL_STYLE` | `virtual` when the bucket's name is part of the host name (Railway) | path style |
| `SESSION_TTL_DAYS` | Sessions nobody opened for this long are deleted with their audio | 30 |
| `MAX_TOTAL_GB` | Audio of all sessions together: a ceiling on the storage bill | 50 |

Limits per session (`LIMITS` in `protocol.ts`): 12 people, 250 MB per file, 2 GB of audio.
