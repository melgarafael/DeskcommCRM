import { redirect } from "next/navigation";

/** Uso e custo é uma aba do Dashboard; o endereço antigo segue valendo para link salvo. */
export default function AdminUsagePage() {
  redirect("/admin/dashboard?aba=uso");
}
