import { metadataDoAdmin } from "@/app/admin/_metadata";
import { LgpdRequestAdminDetail } from "./_client";

export const generateMetadata = metadataDoAdmin({
  title: "Solicitação LGPD — Admin",
});

export default async function AdminLgpdRequestPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <LgpdRequestAdminDetail id={id} />;
}
