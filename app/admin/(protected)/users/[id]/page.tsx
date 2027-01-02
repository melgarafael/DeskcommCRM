import { metadataDoAdmin } from "@/app/admin/_metadata";
import { UserDetailClient } from "./_client";

export const generateMetadata = metadataDoAdmin({ title: "Detalhe de Usuário — Admin Plataforma" });

export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <UserDetailClient id={id} />;
}
