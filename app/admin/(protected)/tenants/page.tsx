import { metadataDoAdmin } from "@/app/admin/_metadata";
import { TenantsClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Tenants — Admin Plataforma" });

export default function AdminTenantsPage() {
  return <TenantsClient />;
}
