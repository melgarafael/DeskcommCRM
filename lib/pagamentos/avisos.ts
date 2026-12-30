/**
 * OS AVISOS À EQUIPE NA CENTRAL. O texto nasce no idioma da empresa
 * (`idiomaDoAviso`) e nunca leva link, código, descrição ou nome do pagador: o
 * botão leva à cobrança, e é lá que se vê o resto. Nunca lança: a cobrança já
 * mudou, e o aviso não pode transformar isso em erro.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

export interface Aviso {
  titulo: string;
  corpo: string;
  valores?: Readonly<Record<string, string | number>>;
  severity?: "info" | "warn" | "critical";
  /** Conta de teste: o título diz, para ninguém contar com o dinheiro. */
  teste?: boolean;
}

const tituloDoAviso = (a: Pick<Aviso, "titulo" | "valores" | "teste">, idioma: Awaited<ReturnType<typeof idiomaDoAviso>>) =>
  `${a.teste ? `[${traduzir("Teste", idioma)}] ` : ""}${preencher(traduzir(a.titulo, idioma), a.valores ?? {})}`;

async function abrir(
  admin: SupabaseClient,
  organizationId: string,
  alvo: { kind: "pagamento_do_cliente"; ref_kind: "pagamento_recebimento"; ref_id: string } | { kind: "conta_de_recebimento"; ref_kind: null; ref_id: null },
  aviso: Aviso,
): Promise<void> {
  try {
    const idioma = await idiomaDoAviso(admin, organizationId);
    const title = tituloDoAviso(aviso, idioma);
    // O mesmo fato lido de novo (reentrega, conferência periódica) não abre outro aviso.
    // ponytail: ler e gravar não é atômico; quem vence o compare-and-set já é um só.
    const busca = admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("kind", alvo.kind)
      .eq("title", title)
      .in("status", ["open", "ack"])
      .limit(1);
    const { data, error: erroDaBusca } = await (alvo.ref_id === null ? busca : busca.eq("ref_id", alvo.ref_id));
    if (erroDaBusca) throw new Error(erroDaBusca.code ?? "sem_codigo");
    if ((data ?? []).length > 0) return;
    const { error } = await admin.from("agent_inbox_items").insert({
      organization_id: organizationId,
      ...alvo,
      severity: aviso.severity ?? "warn",
      title,
      body: preencher(traduzir(aviso.corpo, idioma), aviso.valores ?? {}),
      status: "open",
    });
    if (error) throw new Error(error.code ?? "sem_codigo");
  } catch (e) {
    logger.error("pagamentos.aviso_a_equipe_nao_gravado", {
      organization_id: organizationId,
      kind: alvo.kind,
      ref_id: alvo.ref_id,
      erro: e instanceof Error ? e.message : "desconhecido",
    });
  }
}

export const avisarSobreCobranca = (admin: SupabaseClient, organizationId: string, recebimentoId: string, aviso: Aviso) =>
  abrir(admin, organizationId, { kind: "pagamento_do_cliente", ref_kind: "pagamento_recebimento", ref_id: recebimentoId }, aviso);

export const avisarSobreConta = (admin: SupabaseClient, organizationId: string, aviso: Aviso) =>
  abrir(admin, organizationId, { kind: "conta_de_recebimento", ref_kind: null, ref_id: null }, aviso);

/** O que o aviso contava deixou de valer. Nunca lança. */
export async function resolverAvisoDaConta(admin: SupabaseClient, organizationId: string, aviso: Pick<Aviso, "titulo" | "valores">): Promise<void> {
  const { error } = await admin
    .from("agent_inbox_items")
    .update({ status: "resolved" })
    .eq("organization_id", organizationId)
    .eq("kind", "conta_de_recebimento")
    .eq("title", tituloDoAviso(aviso, await idiomaDoAviso(admin, organizationId)))
    .in("status", ["open", "ack"]);
  if (error) logger.warn("pagamentos.aviso_nao_resolvido", { organization_id: organizationId, codigo: error.code });
}
