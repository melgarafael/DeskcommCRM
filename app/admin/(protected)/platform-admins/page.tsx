import { metadataDoAdmin } from "@/app/admin/_metadata";
import { PlatformAdminsClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Platform Admins — Admin Plataforma" });

export default function AdminPlatformAdminsPage() {
  return <PlatformAdminsClient />;
}
