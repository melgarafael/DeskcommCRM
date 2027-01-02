import { metadataDoAdmin } from "@/app/admin/_metadata";
import { LgpdAdminClient } from "./_client";

export const generateMetadata = metadataDoAdmin({
  title: "LGPD — Admin",
});

export default function AdminLgpdPage() {
  return <LgpdAdminClient />;
}
