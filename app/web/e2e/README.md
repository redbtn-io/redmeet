# Browser tests

These run the app itself in a real browser with a made-up camera and
microphone, against a real LiveKit server and a real MongoDB. `npm test`
leaves them out, and without the settings below they skip.

```sh
livekit-server --dev --bind 127.0.0.1 &   # its keys are devkey / secret
mongod --port 27099 --dbpath "$(mktemp -d)" &
npx playwright-core install chromium      # once

export TEST_MONGODB_URI=mongodb://127.0.0.1:27099/test
export TEST_LIVEKIT_URL=ws://127.0.0.1:7880
export TEST_LIVEKIT_API_KEY=devkey
export TEST_LIVEKIT_API_SECRET=secret
npm run test:e2e -w web
```

- The databases `redmeet-e2e` and `redmeet-e2e-auth` on that server are
  used and filled. Never point this at a database that matters.
- `TEST_CHROMIUM` names another browser, `TEST_APP_SERVER=start` runs what
  `next build` made instead of `next dev`, `TEST_APP_LOG=1` shows its log.
- Neither the app (`local-only.mjs`) nor the browser reaches anything
  outside this machine. The calendar gateway is a stand-in.
- `media-gate.ts` sits between the app and LiveKit, so that a test can hold
  or cut a connection at a moment of its choice.
