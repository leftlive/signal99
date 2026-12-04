import { build } from "esbuild";
import { BEEP_PATTERNS } from "../apps/web/src/lib/audio.ts";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);
const output = "crew-app/dist/dan-prototype/signal99";
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ["app.json", "backend.mjs", "runtime.mjs", "launch-mcp.sh"]) await cp(join("crew-app", file), join(output, file));
await cp("crew-app/agents", join(output, "agents"), { recursive: true });
await cp("skills/signal99", join(output, "skills", "signal99"), { recursive: true });
if (process.env.SIGNAL99_RELEASE_MANIFEST) {
  await cp(process.env.SIGNAL99_RELEASE_MANIFEST, join(output, "skills", "signal99", "release.json"));
}
await cp("LICENSE", join(output, "LICENSE"));
// The bundled server reads the approval hook sender next to server.mjs (approvals.mjs uses import.meta.url).
await cp("skills/signal99/scripts/approval-send.mjs", join(output, "approval-send.mjs"));
await cp("apps/web/dist", join(output, "web"), { recursive: true });
await build({
  entryPoints: {
    exchange: "crew-app/exchange.jsx",
    "receiver-background": "crew-app/desktop/background.jsx",
    "dan-overlay": "crew-app/desktop/overlay.jsx",
    "dan-receiver": "crew-app/desktop/receiver.jsx",
  },
  outdir: join(output, "ui"),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  external: ["react", "react/jsx-runtime", "@kirocrew/app-sdk"],
});
await cp("crew-app/ui/pager-icon.png", join(output, "ui", "pager-icon.png"));
await mkdir(join(output, "web", "desktop"), { recursive: true });
await build({
  entryPoints: {
    "dan-sprites.worker": "crew-app/desktop/dan-sprites.worker.ts",
  },
  outdir: join(output, "web", "desktop"),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
});

// Generate the same pager patterns for the host audio path, which works when
// the hidden desktop renderer has no autoplay activation.
await mkdir(join(output, "sounds"));
for (const [code, pattern] of Object.entries(BEEP_PATTERNS)) {
  const rate = 24_000;
  const on = rate * pattern.onDuration / 1000;
  const off = rate * pattern.offDuration / 1000;
  const frames = (on + off) * pattern.beepCount - off;
  const wave = Buffer.alloc(44 + frames * 2);
  wave.write("RIFF"); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(rate, 24); wave.writeUInt32LE(rate * 2, 28);
  wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34);
  wave.write("data", 36); wave.writeUInt32LE(frames * 2, 40);
  for (let sample = 0; sample < frames; sample++) {
    if (sample % (on + off) < on) {
      const value = (Math.floor(sample * pattern.frequency * 2 / rate) % 2 === 0) ? 9000 : -9000;
      wave.writeInt16LE(value, 44 + sample * 2);
    }
  }
  await writeFile(join(output, "sounds", code + ".wav"), wave);
}

const bundle = async (entry, name) => build({
  entryPoints: [entry],
  outfile: join(output, name),
  bundle: true,
  platform: "node",
  target: "node22.12",
  format: "esm",
  banner: { js: 'import { createRequire as createBundleRequire } from "node:module"; const require = createBundleRequire(import.meta.url);' },
  legalComments: "linked",
  metafile: true,
});
const [server, mcp] = await Promise.all([
  bundle("apps/server/src/index.ts", "server.mjs"),
  bundle("packages/mcp-server/src/index.ts", "mcp.mjs"),
]);
const dependencies = new Set(["node_modules/react", "node_modules/react-dom", "node_modules/scheduler",
  "node_modules/tailwindcss"]);
for (const result of [server, mcp]) {
  for (const file of Object.keys(result.metafile.inputs)) {
    const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
    if (match) dependencies.add(match[1]);
  }
}
const notices = [];
for (const dependency of [...dependencies].sort()) {
  const manifest = JSON.parse(await readFile(join(dependency, "package.json"), "utf8"));
  const files = (await readdir(dependency)).filter((file) => /^(licen[cs]e|copying|notice)(\.|$)/i.test(file));
  if (files.length === 0) throw new Error(`Missing license notice for ${dependency}`);
  for (const file of files.sort()) {
    notices.push(`${manifest.name}@${manifest.version} (${file})\n${await readFile(join(dependency, file), "utf8")}`);
  }
}
await writeFile(join(output, "THIRD-PARTY-NOTICES.txt"), notices.join("\n\n"));
console.log(join(root, output));
