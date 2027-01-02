import { metadataDoAdmin } from "@/app/admin/_metadata";
import { AuditClient } from "./_client";

export const generateMetadata = metadataDoAdmin({
  title: "Audit Log — Admin",
});

export default function AdminAuditPage() {
  return <AuditClient />;
}
