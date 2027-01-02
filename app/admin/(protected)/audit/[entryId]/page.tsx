import { metadataDoAdmin } from "@/app/admin/_metadata";
import { AuditDetailClient } from "./_client";

interface AuditDetailPageProps {
  params: Promise<{ entryId: string }>;
}

export const generateMetadata = metadataDoAdmin({
  title: "Audit Entry — Admin",
});

export default async function AuditDetailPage({ params }: AuditDetailPageProps) {
  const { entryId } = await params;
  return <AuditDetailClient entryId={entryId} />;
}
