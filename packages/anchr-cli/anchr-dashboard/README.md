# Anchr Dashboard

A single-page status/pitch site for the Anchr project — built to be
deployed through Anchr itself, so the proof of the project doubles as
the demo.

## Run locally

```bash
npm install
npm run dev
```

## Deploy through Anchr

```bash
node /path/to/anchr-cli/bin/anchr.js init
node /path/to/anchr-cli/bin/anchr.js deploy
```

Update the CID/gateway values in `index.html`'s "Confirmed live deploy"
panel whenever you have a newer deploy worth featuring.
