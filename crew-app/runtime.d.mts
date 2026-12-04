export function crewDataDirectory(): string;
export function requireCrewNode(): void;
export function publishCrewConnection(data: string, port: number, token: string): void;
export function readCrewConnection(data: string): { base: string; token: string };
