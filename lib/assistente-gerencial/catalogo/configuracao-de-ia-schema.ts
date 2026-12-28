import { z } from "zod";

const nome = z.string().trim().min(2).max(120);
export const configuracaoIA = z.discriminatedUnion("tipo", [
  z.strictObject({
    tipo: z.literal("memoria"),
    nome,
    texto: z.string().trim().min(1).max(2000),
    validade: z.iso.date().nullable(),
  }),
  z.strictObject({
    tipo: z.literal("material"),
    nome,
    itens: z
      .array(
        z.strictObject({
          pergunta: z.string().trim().min(1).max(300),
          resposta: z.string().trim().min(1).max(1600),
        }),
      )
      .min(1)
      .max(12),
  }),
  z.strictObject({ tipo: z.literal("acervo"), nome, materiais: z.array(nome).min(1).max(12) }),
  z.strictObject({
    tipo: z.literal("roteador"),
    nome,
    canal: nome,
    intencoes: z
      .array(
        z.strictObject({
          agente: nome,
          nome,
          descricao: z.string().trim().min(1).max(800),
          exemplos: z.array(z.string().trim().min(1).max(250)).max(8),
        }),
      )
      .min(1)
      .max(12),
  }),
]);
export const telasDaConfiguracao = {
  memoria: "/app/ai/memory",
  material: "/app/ai/knowledge/sources",
  acervo: "/app/ai/agents",
  roteador: "/app/ai/routers",
} as const;
export function dependenciasVisiveis(tipo: string, telas: ReadonlySet<string>) {
  if (tipo === "sugerir_campo" || tipo === "responsavel_do_negocio")
    return telas.has("/app/contacts");
  if (tipo === "proposta") return telas.has("/app/kanban") && telas.has("/app/contacts");
  if (tipo === "reservar") return telas.has("/app/contacts");
  if (tipo === "encerrar_caso") return telas.has("/app/inbox");
  if (tipo === "acervo") return telas.has(telasDaConfiguracao.material);
  if (tipo === "roteador")
    return telas.has(telasDaConfiguracao.acervo) && telas.has("/app/connections");
  return true;
}
export const alvoIA = z.strictObject({ id: z.uuid(), nome, previsto: z.boolean() });
export const passoConfiguracaoIA = z.strictObject({
  tipo: z.literal("configuracao_ia"),
  id: z.uuid(),
  operacao: z.uuid(),
  pedido: configuracaoIA,
  agentes: z.array(alvoIA),
  materiais: z.array(alvoIA),
  canal: z.uuid().nullable(),
  estadoAnterior: z.string().nullable(),
  reaproveitar: z.boolean(),
});
export type PedidoIA = z.infer<typeof configuracaoIA>;
export type PassoIA = z.infer<typeof passoConfiguracaoIA>;
export type AlvoIA = z.infer<typeof alvoIA>;
