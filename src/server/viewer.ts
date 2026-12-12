export type AccountRole = "super_admin" | "manager" | "receptionist";

export type Viewer = {
  sub: string;
  stage: "production" | "preview";
  name: string;
  email: string;
  simulated: boolean;
  kind: "person" | "key";
  role?: AccountRole;
  loginId?: string;
  accountId?: string;
  homeTenantId?: string | null;
};

export function isStaff(viewer: Viewer) {
  return viewer.role === "manager" || viewer.role === "receptionist";
}
