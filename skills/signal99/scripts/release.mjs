import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { get as getHttp } from "node:http";
import { get as getHttps } from "node:https";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export async function releaseManifest(override = process.env.SIGNAL99_RELEASE_MANIFEST) {
  const local = new URL("../release.json", import.meta.url);
  try {
    const manifest = JSON.parse(await readFile(override || local, "utf8"));
    if (!/^[0-9a-f]{40}$/.test(manifest.revision) || !/^\d+\.\d+\.\d+$/.test(manifest.version)) {
      throw new Error("Invalid SIGNAL-99 release revision or version");
    }
    const candidate = manifest.candidate === true || Boolean(override);
    releaseAsset(manifest.runtime, candidate);
    if (manifest.mac !== undefined) {
      const { assets, version, bundle } = manifest.mac;
      if (!/^\d+\.\d+\.\d+$/.test(version) || typeof bundle !== "string" ||
          !/^live\.left\.signal99\.pager(?:\.candidate\.[A-Za-z0-9.-]+)?$/.test(bundle) ||
          (!candidate && bundle !== "live.left.signal99.pager") ||
          !assets || !Object.keys(assets).length) throw new Error("Invalid Mac release metadata");
      for (const [arch, choices] of Object.entries(assets)) {
        if (!["arm64", "x86_64"].includes(arch) || !choices || !Object.keys(choices).length) {
          throw new Error("Invalid Mac release architecture");
        }
        for (const [kind, asset] of Object.entries(choices)) {
          if (kind !== "notarized" && kind !== "unnotarized") throw new Error("Invalid Mac release signing status");
          releaseAsset(asset, candidate);
        }
      }
    }
    return manifest;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

export function releaseAsset(asset, candidate = Boolean(process.env.SIGNAL99_RELEASE_MANIFEST)) {
  if (!asset || !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error("Missing SIGNAL-99 asset or invalid SHA-256");
  const url = new URL(asset.url);
  const official = url.origin === "https://github.com" &&
    url.pathname.startsWith("/leftlive/signal99/releases/download/");
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if (url.username || url.password || url.hash || (!official && !(candidate && loopback))) {
    throw new Error("SIGNAL-99 asset URL must point to the official release or an explicit loopback candidate");
  }
  return { url: url.href, sha256: asset.sha256 };
}

export async function downloadVerified(asset, destination) {
  const original = new URL(asset.url);
  const signal = AbortSignal.timeout(180_000);
  const request = async (url, remaining = 4) => {
    const response = await new Promise((resolve, reject) => {
      const get = url.protocol === "https:" ? getHttps : getHttp;
      get(url, { signal }, resolve).once("error", reject);
    });
    if (response.statusCode === 200) return response;
    response.resume();
    if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location && remaining > 0) {
      const next = new URL(response.headers.location, url);
      if (next.origin === original.origin ||
          (original.origin === "https://github.com" && next.origin === "https://release-assets.githubusercontent.com")) {
        return request(next, remaining - 1);
      }
    }
    throw new Error("Release download returned HTTP " + response.statusCode);
  };
  const response = await request(original);
  const hash = createHash("sha256");
  let size = 0;
  await pipeline(response, new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length;
      if (size > 250 * 1024 * 1024) return callback(new Error("Release download exceeded 250 MiB"));
      hash.update(chunk);
      callback(null, chunk);
    },
  }), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
  if (hash.digest("hex") !== asset.sha256) throw new Error("Release SHA-256 mismatch");
}
