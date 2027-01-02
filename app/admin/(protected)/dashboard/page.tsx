import { metadataDoAdmin } from "@/app/admin/_metadata";
import { DashboardClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Dashboard — Admin Plataforma" });

export default function AdminDashboardPage() {
  return <DashboardClient />;
}
