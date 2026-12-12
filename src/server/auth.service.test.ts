import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { CatalogService } from "./catalog.service.js";
import { AuthService } from "./auth.service.js";
import { sql } from "./db.js";
import { SeedService } from "./seed.service.js";
import { TenantService } from "./tenant.service.js";

describe("desk login", () => {
  const seed = new SeedService();
  const auth = new AuthService(seed);
  const tenants = new TenantService();
  const catalog = new CatalogService(tenants);

  it("keeps a receptionist inside one clinic and lets the owner see every customer", async () => {
    const reception = await auth.login("abc.reception", "clinic123");
    const manager = await auth.login("abc.manager", "clinic123");
    const owner = await auth.login("owner", "meridian");

    expect(reception.viewer.role).toBe("receptionist");
    expect(reception.viewer.homeTenantId).toBeTruthy();
    expect(manager.viewer.role).toBe("manager");
    expect(manager.viewer.homeTenantId).toBe(reception.viewer.homeTenantId);
    expect(owner.viewer.role).toBe("super_admin");
    expect(owner.viewer.homeTenantId).toBeNull();

    await expect(auth.login("abc.reception", "wrong-pass")).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(auth.login("missing.user", "clinic123")).rejects.toBeInstanceOf(UnauthorizedException);

    const clinic = await tenants.get(reception.viewer, reception.viewer.homeTenantId!);
    expect(clinic.name).toBe("ABC Dental Clinic");
    const hotel = await sql<{ id: string }>(
      `select id from tenants where owner_sub = 'platform' and slug = 'grand-horizon'`,
    );
    await expect(tenants.get(reception.viewer, hotel[0]!.id)).rejects.toThrow("Workspace not found");
    await expect(tenants.get(manager.viewer, hotel[0]!.id)).rejects.toThrow("Workspace not found");

    const receptionWorkspaces = await seed.list(reception.viewer);
    expect(receptionWorkspaces.map((item) => item.name)).toEqual(["ABC Dental Clinic"]);
    const ownerWorkspaces = await seed.list(owner.viewer);
    expect(ownerWorkspaces.map((item) => item.slug)).toEqual(expect.arrayContaining(["abc-dental", "grand-horizon", "fitzone"]));

    await expect(catalog.directory(reception.viewer, "")).rejects.toBeInstanceOf(ForbiddenException);
    await expect(seed.create(reception.viewer, "Side clinic", "clinic")).rejects.toBeInstanceOf(ForbiddenException);

    const directory = await catalog.directory(owner.viewer, "Priya");
    expect(directory.tenants.some((item) => item.slug === "grand-horizon" && item.customers > 0)).toBe(true);
    expect(directory.customers.some((item) => item.name === "Priya Nair" && item.tenantName === "ABC Dental Clinic")).toBe(true);
    expect(directory.customers.every((item) => item.tenantName === "ABC Dental Clinic" || item.name.toLowerCase().includes("priya"))).toBe(true);

    const again = await auth.viewerFromToken(reception.token);
    expect(again?.loginId).toBe("abc.reception");
    await auth.logout(reception.token);
    expect(await auth.viewerFromToken(reception.token)).toBeNull();
  }, 60000);
});
