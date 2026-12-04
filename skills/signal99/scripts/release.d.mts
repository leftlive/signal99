export type Asset = { url: string; sha256: string };
export type ReleaseManifest = {
  revision: string;
  version: string;
  candidate?: boolean;
  runtime?: Asset;
  mac?: {
    version: string;
    bundle?: string;
    assets?: Partial<Record<"arm64" | "x86_64", { notarized?: Asset; unnotarized?: Asset }>>;
  };
};
export function releaseManifest(override?: string): Promise<ReleaseManifest | null>;
export function releaseAsset(asset: Asset | undefined, candidate?: boolean): Asset;
export function downloadVerified(asset: Asset, destination: string): Promise<void>;
