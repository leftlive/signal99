export type KiroProfile =
  | { state: "missing" | "failed"; bin?: undefined; home?: undefined }
  | { state: "unverified"; bin: string; home: string | undefined; alternatives: string[] };
export type ProfileState = KiroProfile["state"] | "login";
export function kiroProfile(env?: NodeJS.ProcessEnv): KiroProfile;
export function kiroEnvironment(home: string | undefined, workspace: string): NodeJS.ProcessEnv;
export function probeKiro(profile: KiroProfile, cwd: string): Promise<ProfileState>;
