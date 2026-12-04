import { readFile } from "node:fs/promises";
import { releaseAsset } from "./release.mjs";

export const macConfirm = "Confirm the package came from SIGNAL-99 Releases or a verified local candidate. Try opening it once. If macOS blocks it, open System Settings → Privacy & Security, select Open Anyway for SIGNAL-99, and confirm.";

export function macArguments(manifest, base, channel, dan, candidate = false) {
  const url = new URL(base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || !/^[A-Za-z0-9_-]{1,64}$/.test(channel) ||
      !["show", "hide"].includes(dan)) throw new Error("Invalid Mac receiver configuration");
  const mac = manifest?.mac;
  if (!mac || !/^\d+\.\d+\.\d+$/.test(mac.version)) throw new Error("This release has no Mac receiver package.");
  const bundle = mac.bundle ?? "live.left.signal99.pager";
  if (bundle !== "live.left.signal99.pager" &&
      !(candidate && /^live\.left\.signal99\.pager\.candidate\.[A-Za-z0-9.-]+$/.test(bundle))) {
    throw new Error("Invalid Mac release bundle identity");
  }
  const assets = ["arm64", "x86_64"].flatMap((arch) => {
    const choices = mac.assets?.[arch];
    const preferred = choices?.notarized ?? choices?.unnotarized;
    if (!preferred) return ["", ""];
    const { url, sha256 } = releaseAsset(preferred, candidate);
    return [url, sha256];
  });
  if (!assets.some(Boolean)) throw new Error("This release has no Mac receiver package.");
  return [url.origin, channel, dan, mac.version, bundle, ...assets];
}

export async function macCommand(path, args) {
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
  return "/bin/sh -c " + quote(await readFile(path, "utf8")) + " signal99-mac " + args.map(quote).join(" ");
}
