export const INDUSTRIES = ["clinic", "hotel", "gym", "salon", "other"] as const;

export type Industry = (typeof INDUSTRIES)[number];

export type EntityKind = { singular: string; plural: string };

export const MODULES = ["people", "resources", "services", "bookings", "team", "knowledge", "agent", "inbox"] as const;

export type ModuleId = (typeof MODULES)[number];

export type TenantSetup = {
  customer: string;
  customers: string;
  resourceKinds: EntityKind[];
  service: string;
  services: string;
  booking: string;
  bookings: string;
  team: string;
  modules: ModuleId[];
};

export type Terminology = {
  industry: Industry;
  industryLabel: string;
  customer: string;
  customers: string;
  resource: string;
  resources: string;
  service: string;
  services: string;
  booking: string;
  bookings: string;
  catalog: string;
  team: string;
  resourceKinds?: EntityKind[];
  modules?: ModuleId[];
};

export const TERMINOLOGY: Record<Industry, Terminology> = {
  clinic: {
    industry: "clinic",
    industryLabel: "Clinic",
    customer: "Patient",
    customers: "Patients",
    resource: "Doctor",
    resources: "Doctors",
    service: "Consultation",
    services: "Consultations",
    booking: "Appointment",
    bookings: "Appointments",
    catalog: "Doctors & services",
    team: "Clinical team",
  },
  hotel: {
    industry: "hotel",
    industryLabel: "Hotel",
    customer: "Guest",
    customers: "Guests",
    resource: "Room",
    resources: "Rooms",
    service: "Room type",
    services: "Room types",
    booking: "Reservation",
    bookings: "Reservations",
    catalog: "Rooms",
    team: "Hotel team",
  },
  gym: {
    industry: "gym",
    industryLabel: "Gym",
    customer: "Member",
    customers: "Members",
    resource: "Trainer",
    resources: "Trainers",
    service: "Class",
    services: "Classes & sessions",
    booking: "Session",
    bookings: "Sessions",
    catalog: "Trainers & classes",
    team: "Coaching team",
  },
  salon: {
    industry: "salon",
    industryLabel: "Salon",
    customer: "Client",
    customers: "Clients",
    resource: "Stylist",
    resources: "Stylists",
    service: "Service",
    services: "Services",
    booking: "Appointment",
    bookings: "Appointments",
    catalog: "Stylists & services",
    team: "Salon team",
  },
  other: {
    industry: "other",
    industryLabel: "Service business",
    customer: "Customer",
    customers: "Customers",
    resource: "Resource",
    resources: "Resources",
    service: "Service",
    services: "Services",
    booking: "Booking",
    bookings: "Bookings",
    catalog: "Services & resources",
    team: "Team",
  },
};

export const SETUP_PRESETS: Record<Industry, TenantSetup> = {
  clinic: {
    customer: "Patient",
    customers: "Patients",
    resourceKinds: [{ singular: "Doctor", plural: "Doctors" }],
    service: "Consultation",
    services: "Consultations",
    booking: "Appointment",
    bookings: "Appointments",
    team: "Clinical team",
    modules: [...MODULES],
  },
  hotel: {
    customer: "Guest",
    customers: "Guests",
    resourceKinds: [{ singular: "Room", plural: "Rooms" }],
    service: "Stay",
    services: "Stays",
    booking: "Reservation",
    bookings: "Reservations",
    team: "Hotel team",
    modules: [...MODULES],
  },
  gym: {
    customer: "Customer",
    customers: "Customers",
    resourceKinds: [
      { singular: "Coach", plural: "Coaches" },
      { singular: "Personal trainer", plural: "Personal trainers" },
    ],
    service: "Session",
    services: "Sessions",
    booking: "Booking",
    bookings: "Bookings",
    team: "Gym team",
    modules: [...MODULES],
  },
  salon: {
    customer: "Client",
    customers: "Clients",
    resourceKinds: [{ singular: "Stylist", plural: "Stylists" }],
    service: "Service",
    services: "Services",
    booking: "Appointment",
    bookings: "Appointments",
    team: "Salon team",
    modules: [...MODULES],
  },
  other: {
    customer: "Customer",
    customers: "Customers",
    resourceKinds: [{ singular: "Resource", plural: "Resources" }],
    service: "Service",
    services: "Services",
    booking: "Booking",
    bookings: "Bookings",
    team: "Team",
    modules: [...MODULES],
  },
};

export function presetFor(industry: Industry): TenantSetup {
  return JSON.parse(JSON.stringify(SETUP_PRESETS[industry])) as TenantSetup;
}

export function resourceKindsOf(terms: Pick<Terminology, "resource" | "resources" | "resourceKinds">): EntityKind[] {
  if (terms.resourceKinds && terms.resourceKinds.length > 0) return terms.resourceKinds;
  return [{ singular: terms.resource, plural: terms.resources }];
}

export function modulesOf(terms: Pick<Terminology, "modules">): ModuleId[] {
  if (terms.modules && terms.modules.length > 0) return terms.modules;
  return [...MODULES];
}

export function setupFromTerminology(terms: Terminology): TenantSetup {
  return {
    customer: terms.customer,
    customers: terms.customers,
    resourceKinds: resourceKindsOf(terms).map((kind) => ({ ...kind })),
    service: terms.service,
    services: terms.services,
    booking: terms.booking,
    bookings: terms.bookings,
    team: terms.team,
    modules: [...modulesOf(terms)],
  };
}

function asSetup(value: unknown): TenantSetup | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const text = (key: string) => (typeof row[key] === "string" ? row[key].trim() : "");
  const customer = text("customer");
  const customers = text("customers");
  const service = text("service");
  const services = text("services");
  const booking = text("booking");
  const bookings = text("bookings");
  const team = text("team");
  if ([customer, customers, service, services, booking, bookings, team].some((item) => item.length < 2 || item.length > 40)) return null;
  if (!Array.isArray(row.resourceKinds) || row.resourceKinds.length < 1 || row.resourceKinds.length > 6) return null;
  const resourceKinds: EntityKind[] = [];
  for (const kind of row.resourceKinds) {
    if (!kind || typeof kind !== "object") return null;
    const item = kind as Record<string, unknown>;
    const singular = typeof item.singular === "string" ? item.singular.trim() : "";
    const plural = typeof item.plural === "string" ? item.plural.trim() : "";
    if (singular.length < 2 || plural.length < 2 || singular.length > 40 || plural.length > 40) return null;
    resourceKinds.push({ singular, plural });
  }
  if (!Array.isArray(row.modules) || row.modules.length < 1) return null;
  const allowed = new Set<string>(MODULES);
  const modules: ModuleId[] = [];
  for (const item of row.modules) {
    if (typeof item !== "string" || !allowed.has(item)) return null;
    if (!modules.includes(item as ModuleId)) modules.push(item as ModuleId);
  }
  if (modules.length < 1) return null;
  return { customer, customers, resourceKinds, service, services, booking, bookings, team, modules };
}

export function resolveTerminology(industry: Industry, setup: unknown): Terminology {
  const base = TERMINOLOGY[industry];
  const saved = asSetup(setup);
  if (!saved) {
    return {
      ...base,
      resourceKinds: [{ singular: base.resource, plural: base.resources }],
      modules: [...MODULES],
    };
  }
  const resourcesLabel = saved.resourceKinds.map((kind) => kind.plural).join(" & ");
  const showResources = saved.modules.includes("resources");
  const showServices = saved.modules.includes("services");
  let catalog = resourcesLabel;
  if (showResources && showServices) catalog = `${resourcesLabel} & ${saved.services.toLowerCase()}`;
  else if (showServices) catalog = saved.services;
  return {
    ...base,
    customer: saved.customer,
    customers: saved.customers,
    resource: saved.resourceKinds[0].singular,
    resources: saved.resourceKinds.length > 1 ? resourcesLabel : saved.resourceKinds[0].plural,
    service: saved.service,
    services: saved.services,
    booking: saved.booking,
    bookings: saved.bookings,
    team: saved.team,
    catalog,
    resourceKinds: saved.resourceKinds,
    modules: saved.modules,
  };
}

export const TOOL_NAMES = [
  "getBusinessInformation",
  "getCustomerDetails",
  "checkAvailability",
  "createAppointment",
  "rescheduleAppointment",
  "cancelAppointment",
  "getAppointmentDetails",
  "requestHumanHandover",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export const SOURCE_LABELS: Record<string, string> = {
  ai_whatsapp: "AI WhatsApp",
  ai_phone: "AI Phone",
  website: "Website",
  manual: "Manual dashboard",
  ai_web: "AI web chat",
};

export const STATUS_LABELS: Record<string, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  completed: "Completed",
  no_show: "No-show",
  ai_handling: "AI handling",
  waiting_staff: "Waiting for staff",
  staff_handling: "Staff handling",
  resolved: "Resolved",
};
