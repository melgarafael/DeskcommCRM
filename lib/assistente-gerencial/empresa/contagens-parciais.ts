import "server-only";
import { createClient } from "@/lib/supabase/server";
import type { Sessao } from "./acesso";

// A consulta da tela falhou. Não usar chave administrativa, nomes ou segredos
// para substituí-la. Cada total mede as linhas visíveis no momento da consulta.
export async function contagensParciais(c: Sessao, area: "importacoes" | "origens" | "extensoes") {
  const db = await createClient();
  const imp = () =>
    db
      .from("import_batches")
      .select("status", { count: "exact", head: true })
      .eq("organization_id", c.org);
  const entradas = () =>
    db
      .from("webhook_sources")
      .select("is_active", { count: "exact", head: true })
      .eq("organization_id", c.org);
  const extensoes = () =>
    db
      .from("organization_extensions")
      .select("enabled", { count: "exact", head: true })
      .eq("organization_id", c.org);
  const { count, error } = await (area === "importacoes"
    ? imp()
    : area === "origens"
      ? entradas()
      : extensoes());
  if (error || count === null) return null;
  const detalhe = async (query: PromiseLike<{ error: unknown; count: number | null }>) => {
    const r = await query;
    return r.error ? null : r.count;
  };
  const medidas =
    area === "importacoes"
      ? {
          lotes_com_falhas: await detalhe(imp().gt("failed_rows", 0)),
          lotes_com_conflitos: await detalhe(imp().gt("conflict_rows", 0)),
          lotes_pendentes: await detalhe(imp().eq("status", "pending")),
        }
      : area === "origens"
        ? { entradas_ativas: await detalhe(entradas().eq("is_active", true)) }
        : { vinculos_habilitados: await detalhe(extensoes().eq("enabled", true)) };
  return {
    area,
    estado: "parcial",
    consulta_nativa: "indisponivel",
    registros_visiveis_na_empresa: count,
    unidade:
      area === "importacoes" ? "lotes" : area === "origens" ? "entradas" : "vinculos_de_extensao",
    ...medidas,
  };
}
