export function getIdentity(request: unknown): Promise<
  | { verified: false; reason: string }
  | {
      verified: true;
      sub: string;
      name: string;
      email: string;
      simulated: boolean;
      kind: string;
      stage?: string;
    }
>;
