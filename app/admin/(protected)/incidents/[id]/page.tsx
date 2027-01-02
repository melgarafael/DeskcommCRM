import { metadataDoAdmin } from "@/app/admin/_metadata";
import { IncidentDetailClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Detalhe do Incidente — Admin Plataforma" });

export default async function AdminIncidentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <IncidentDetailClient id={id} />;
}
