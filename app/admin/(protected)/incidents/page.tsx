import { metadataDoAdmin } from "@/app/admin/_metadata";
import { IncidentsClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Incidentes — Admin Plataforma" });

export default function AdminIncidentsPage() {
  return <IncidentsClient />;
}
