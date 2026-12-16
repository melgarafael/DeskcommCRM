/**
 * useImportContacts — POST multipart de UM lote de CSV para /api/v1/contacts/import.
 *
 * A planilha inteira não vai numa requisição só: o diálogo a divide em lotes
 * (`lib/csv/lotes.ts`) e chama `enviarLote` para cada um, em sequência. Este
 * hook só sabe enviar um lote e dizer, com `FalhaDoLote`, se a falha foi de
 * rede/servidor (reenviável — a rota deduplica) ou uma recusa do conteúdo.
 *
 * Usa fetch cru (não o apiClient) porque o client serializa body como JSON e
 * não fala FormData — mesmo padrão de hooks/ai/useSkills.ts.
 */
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import { FalhaDoLote } from "@/lib/csv/lotes";
import type { ApiErrorBody } from "@/lib/api/types";
import { randomId } from "@/lib/random-id";

export interface ImportContactsResult {
  total_linhas: number;
  imported: number;
  skipped_duplicates: number;
  /** #5296 — só quando a opção "acrescentar etiquetas" vai ligada no lote. */
  tagged_existing?: number;
  /** #5296 — quantas etiquetas foram somadas aos contatos que já existiam. */
  tags_added?: number;
  /**
   * #6227 — quem recebeu a etiqueta específica da lista (a leva), somando
   * contatos novos e existentes. Vem só quando o lote pediu uma etiqueta.
   */
  added_to_list?: number;
  errors: Array<{ linha: number; motivo: string }>;
}

export async function enviarLoteDeContatos(
  texto: string,
  /** #5649: etiqueta aplicada a TODOS os contatos do lote (a leva da planilha). */
  etiquetaDaLeva?: string | null,
  /**
   * #5296 (saída 2): em vez de pular o contato que já existe, SOMA as etiquetas
   * da planilha às que ele já tem. Ausente/falso mantém o comportamento de
   * sempre — o campo só vai no multipart quando a pessoa marcou a opção.
   */
  acrescentarEtiquetas = false,
): Promise<ImportContactsResult> {
  const form = new FormData();
  form.append("file", new File([texto], "lote.csv", { type: "text/csv" }));
  // Cada lote leva a MESMA etiqueta: a campanha filtra por ela, e um lote sem a
  // marca sumiria da lista sem ninguém ver.
  if (etiquetaDaLeva) form.append("tag", etiquetaDaLeva);
  if (acrescentarEtiquetas) form.append("acrescentar_etiquetas", "true");
  // Fetch cru não passa pelo `apiClient`, que carimba a organização da aba:
  // carimbamos aqui. Uma importação longa atravessa uma troca de organização
  // feita em outra aba, e o lote seguinte deve ser recusado (409), não gravado
  // na organização nova.
  const orgId = orgDaAba()?.orgId;
  let res: Response;
  try {
    res = await fetch("/api/v1/contacts/import", {
      method: "POST",
      headers: { "Idempotency-Key": randomId(), ...(orgId ? { [HEADER_ORG_DA_ABA]: orgId } : {}) },
      body: form,
      credentials: "same-origin",
    });
  } catch {
    throw new FalhaDoLote("Não foi possível enviar o arquivo.", null);
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Proxy devolveu HTML (504 do Traefik, por exemplo): não é recado para a tela.
    parsed = null;
  }
  if (!res.ok) {
    const e = (parsed as ApiErrorBody | null)?.error;
    throw new FalhaDoLote(e?.message ?? "O servidor não respondeu como esperado.", res.status);
  }
  const data = (parsed as { data?: ImportContactsResult } | null)?.data;
  if (!data) throw new FalhaDoLote("Resposta inesperada do servidor.", res.status);
  return data;
}

export function useImportContacts() {
  const qc = useQueryClient();
  const aoTerminar = useCallback(() => {
    // A lista pode ter crescido em qualquer página/filtro — invalida tudo.
    void qc.invalidateQueries({ queryKey: ["contacts"] });
  }, [qc]);
  return { enviarLote: enviarLoteDeContatos, aoTerminar };
}
