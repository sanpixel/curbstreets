// Copies MediaPipe's WebAssembly files into public/ so the app (and the phone apps) load them from this site.
import { cpSync, mkdirSync } from "node:fs";
mkdirSync("public/mediapipe", { recursive: true });
cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/mediapipe/wasm", { recursive: true });
console.log("mediapipe wasm copied to public/mediapipe/wasm");
