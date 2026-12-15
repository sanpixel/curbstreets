# Curbstreets

Point your phone at traffic. Every car gets a tag: make, model, year and what it's worth, live.

**Live:** https://curbstreets.clocknumbers.com · **Android app:** https://curbstreets.clocknumbers.com/download/curbstreets.apk

## How it works

1. **Find and follow, on the phone.** MediaPipe's object detector (EfficientDet-Lite0, Apache-2.0) runs in the
   browser on the GPU and boxes every car, truck, bus and motorcycle in each frame. `src/lib/tracker.ts` gives each
   one an ID that sticks while it's in view, so tags appear with the car and slide with it.
2. **One good look per vehicle.** For each vehicle the app keeps the sharpest, largest crop from its first
   half-second and sends only that one picture to `/api/identify`.
3. **Name and value.** `/api/identify` asks Gemini Flash for make, model, trim (only when sure), the model-year
   range and most likely year, a confidence, and a private-party value range at typical mileage. Values are
   estimates, labelled "est.", never "KBB".
4. **Tags and tally.** Each tag shows the year, make and model and the value range, with a line to the car;
   anything over $80k is gold. The top bar counts cars, the total value that passed you, and the priciest.
   Tap a tag for details. Each drive is logged on the phone and can be shared.

Only one cropped photo per vehicle leaves the phone, and it isn't kept.

## Run it

```
npm install          # also copies MediaPipe's wasm into public/mediapipe
npm run dev
```

Server env (Vercel): `GEMINI_API_KEY` (required to name cars), `GEMINI_MODEL` (default `gemini-flash-latest`).

## Phone apps (Capacitor)

The Android and iOS apps are Capacitor shells around the live site (`capacitor.config.ts` → `server.url`), so every
deploy reaches them without an app update.

- **Android:** `npm run android` (needs the Android SDK; `ANDROID_HOME`). The APK lands in
  `android/app/build/outputs/apk/debug/`; the current one is served at `/download/curbstreets.apk` for sideloading.
- **iPhone:** `npx cap open ios` on a Mac, then build and upload to TestFlight with the Apple Developer account.

## Plan and research

- Plan: [baseline/STICKER-SHOCK.md](https://github.com/sanpixel/baseline/blob/main/STICKER-SHOCK.md)
- Research: [baseline/reports/Car value camera.md](https://github.com/sanpixel/baseline/blob/main/reports/Car%20value%20camera.md)
