import { z } from "zod";

import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { ApiError } from "@/lib/api/types";

import { conferirContato } from "./contato-no-texto";
import { idDoItem, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import type { CtxOperacao, ItemDaProposta, Operacao, Recibo } from "./tipos";

export const memoriaAnotarSchema = z.strictObject({
  titulo: z.string().trim().min(1).max(200),
  texto: z.string().trim().min(1).max(10_000),
  /** Último dia em que vale; sem data, vale até alguém arquivar. */
  valida_ate: z.iso.date().optional(),
});
type MemoriaAnotar = z.infer<typeof memoriaAnotarSchema>;

const idDaAnotacao = (item: Pick<ItemDaProposta, "id">) => idDoItem(item, "anotacao");
const recibo = (item: ItemDaProposta): Recibo => ({ alvo_tipo: "anotacao", alvo_id: idDaAnotacao(item) });

const registrar = (ctx: CtxOperacao, action: AuditAction, id: string, status: string) =>
  audit({
    action,
    actorUserId: ctx.ator.userId,
    organizationId: ctx.orgId,
    resourceType: "org_memory_entries",
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { source: "trabalhadores", status },
  });

/** Uma regra na memória da empresa: todo agente passa a segui-la. */
export const memoriaAnotar: Operacao<MemoriaAnotar> = {
  chave: "memoria.anotar",
  rotulo: "Anotar na memória da empresa",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: memoriaAnotarSchema,

  async prever(ctx, c) {
    const { data, error } = await ctx.admin
      .from("org_memory_entries")
      .select("id")
      .eq("organization_id", ctx.orgId)
      .eq("status", "active")
      .eq("body", c.texto)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`org_memory_entries: ${error.message}`);
    const contato = await conferirContato(ctx, `${c.titulo}\n${c.texto}`, "", "texto");
    const item = itemPrevisto({
      alvo_tipo: "anotacao",
      acao: "criar",
      depois: { titulo: c.titulo, texto: c.texto, valida_ate: c.valida_ate ?? null },
      efeitos: [{ classe: "muda_atendimento_da_ia", codigo: "todos_os_agentes_passam_a_seguir", quantidade: null }, ...contato.avisos],
    });
    return {
      conteudo: c,
      base: {},
      itens: [item],
      efeitos: somarEfeitos(item.efeitos),
      impedimentos: [
        ...(data ? [{ codigo: "ja_esta_assim", onde: "texto" }] : []),
        ...contato.impedimentos,
      ],
      reversivel: true,
    };
  },

  conferir: async () => ({ ok: true }),

  async aplicar(ctx, proposta, item) {
    if (await memoriaAnotar.localizar(ctx, proposta, item)) return recibo(item);
    const depois = item.depois as { titulo: string; texto: string; valida_ate: string | null };
    const { error } = await ctx.admin.from("org_memory_entries").insert({
      id: idDaAnotacao(item),
      organization_id: ctx.orgId,
      title: depois.titulo,
      body: depois.texto,
      source: "agent",
      status: "active",
      created_by: ctx.ator.userId,
      valid_until: depois.valida_ate,
    });
    if (error) throw new Error(`org_memory_entries: ${error.message}`);
    await registrar(ctx, "ai.org_memory_entry_created", idDaAnotacao(item), "active");
    return recibo(item);
  },

  /** O id é do item: se a anotação existe, entrou, mesmo já arquivada por alguém. Com recibo, a pergunta é se ela ainda vale. */
  async localizar(ctx, _proposta, item) {
    const linha = await lerLinha<{ status: string }>(ctx, "org_memory_entries", idDaAnotacao(item), "status");
    return linha && (!item.recibo || linha.status === "active") ? recibo(item) : null;
  },

  async reverter(ctx, _proposta, item) {
    const id = idDaAnotacao(item);
    const depois = item.depois as { titulo: string; texto: string };
    const { data, error } = await ctx.admin
      .from("org_memory_entries")
      .update({ status: "archived", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("organization_id", ctx.orgId)
      .eq("status", "active")
      .eq("title", depois.titulo)
      .eq("body", depois.texto)
      .select("id")
      .maybeSingle();
    if (error) throw new Error(`org_memory_entries: ${error.message}`);
    if (!data) throw new ApiError(409, "state_conflict", { motivo: "mudou_desde_a_aplicacao" }, ctx.requestId);
    await registrar(ctx, "ai.org_memory_entry_updated", id, "archived");
    return recibo(item);
  },
};
