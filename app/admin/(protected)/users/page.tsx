import { metadataDoAdmin } from "@/app/admin/_metadata";
import { UsersClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Usuários — Admin Plataforma" });

export default function AdminUsersPage() {
  return <UsersClient />;
}
