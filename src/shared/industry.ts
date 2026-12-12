export const INDUSTRIES = ["clinic", "hotel", "gym", "salon", "other"] as const;

export type Industry = (typeof INDUSTRIES)[number];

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
