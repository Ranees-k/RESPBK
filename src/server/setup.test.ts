import { describe, expect, it } from "vitest";
import { resolveTerminology, SETUP_PRESETS } from "../shared/industry.js";
import { tenantSetupSchema } from "../shared/schemas.js";

describe("workspace setup", () => {
  it("keeps clinic words when a tenant has no setup", () => {
    const terms = resolveTerminology("clinic", {});
    expect(terms.customer).toBe("Patient");
    expect(terms.resource).toBe("Doctor");
    expect(terms.resourceKinds?.[0]?.singular).toBe("Doctor");
  });

  it("names a gym as customers, coaches, and personal trainers", () => {
    const setup = tenantSetupSchema.parse(SETUP_PRESETS.gym);
    const terms = resolveTerminology("gym", setup);
    expect(terms.customer).toBe("Customer");
    expect(terms.customers).toBe("Customers");
    expect(terms.resourceKinds?.map((kind) => kind.singular)).toEqual(["Coach", "Personal trainer"]);
    expect(terms.resources).toBe("Coaches & Personal trainers");
    expect(terms.catalog).toBe("Coaches & Personal trainers & sessions");
    expect(terms.modules).toContain("people");
    expect(terms.modules).toContain("resources");
  });

  it("keeps the current gym words until the owner saves a setup", () => {
    const terms = resolveTerminology("gym", {});
    expect(terms.customer).toBe("Member");
    expect(terms.resource).toBe("Trainer");
  });

  it("hides the catalog services name when that module is off", () => {
    const setup = tenantSetupSchema.parse({
      ...SETUP_PRESETS.salon,
      modules: SETUP_PRESETS.salon.modules.filter((item) => item !== "services"),
    });
    const terms = resolveTerminology("salon", setup);
    expect(terms.catalog).toBe("Stylists");
    expect(terms.modules).not.toContain("services");
  });
});
