import { z } from "zod";

/**
 * VÁRIOS ROTEIROS NO MESMO FUNIL DE COLD CALL — sem tabela.
 *
 * Moram em `crm_pipelines.settings.cold_call.roteiros`, ao lado do `roteiro` de sempre.
 * O `roteiro` antigo NÃO é migrado: funil sem `roteiros` lê como um roteiro só, com id fixo,
 * e o `PATCH /api/v1/cold-call` de hoje continua editando esse mesmo texto.
 *
 * A leitura de `settings.cold_call` que decide o que é cold call continua em `regras.ts`
 * (`configDoFunil`). Aqui só se lê os roteiros, para `settings` de qualquer formato não derrubar
 * a fila.
 */
export const LIMITE_DE_ROTEIROS = 20;
export const ID_DO_ROTEIRO_PRINCIPAL = "principal";
export const NOME_DO_ROTEIRO_PRINCIPAL = "Roteiro principal";

const idSchema = z.string().regex(/^[a-z0-9-]{1,64}$/);

export const roteiroDoFunilSchema = z.object({
  id: idSchema,
  nome: z.string().trim().min(1).max(80),
  texto: z.string().trim().min(1).max(10_000),
});
export type RoteiroDoFunil = z.infer<typeof roteiroDoFunilSchema>;

/** Corpo do `PUT /api/v1/cold-call/roteiros`. Ids repetidos são recusados aqui, não no banco. */
export const roteirosPayloadSchema = z
  .object({
    roteiros: z.array(roteiroDoFunilSchema).min(1).max(LIMITE_DE_ROTEIROS),
    roteiro_padrao_id: idSchema,
  })
  .superRefine((v, ctx) => {
    const ids = v.roteiros.map((r) => r.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", path: ["roteiros"], message: "roteiro_id_repetido" });
    }
    if (!ids.includes(v.roteiro_padrao_id)) {
      ctx.addIssue({ code: "custom", path: ["roteiro_padrao_id"], message: "roteiro_padrao_inexistente" });
    }
  });
export type RoteirosDoFunilPayload = z.infer<typeof roteirosPayloadSchema>;

const lidoSchema = z.object({
  roteiro: z.string().default(""),
  roteiros: z.array(roteiroDoFunilSchema).max(LIMITE_DE_ROTEIROS).default([]),
  roteiro_padrao_id: idSchema.nullable().default(null),
});

export interface RoteirosDoFunil {
  roteiros: RoteiroDoFunil[];
  padraoId: string | null;
}

function objeto(valor: unknown): Record<string, unknown> {
  return valor && typeof valor === "object" && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}

/**
 * Todos os roteiros do funil. Funil antigo, só com `roteiro`, vira um roteiro só, "Roteiro
 * principal", com o mesmo texto — nenhum dado é reescrito. Funil sem cold call não tem roteiro.
 */
export function roteirosDoFunil(settings: unknown): RoteirosDoFunil {
  const lido = lidoSchema.safeParse(objeto(settings).cold_call);
  if (!lido.success) return { roteiros: [], padraoId: null };
  const { roteiro, roteiros, roteiro_padrao_id } = lido.data;
  if (roteiros.length > 0) {
    // Padrão apagado ou fora da lista não deixa a fila sem roteiro: cai no primeiro.
    const padraoId = roteiros.some((r) => r.id === roteiro_padrao_id) ? roteiro_padrao_id! : roteiros[0]!.id;
    return { roteiros, padraoId };
  }
  if (!roteiro.trim()) return { roteiros: [], padraoId: null };
  return {
    roteiros: [{ id: ID_DO_ROTEIRO_PRINCIPAL, nome: NOME_DO_ROTEIRO_PRINCIPAL, texto: roteiro }],
    padraoId: ID_DO_ROTEIRO_PRINCIPAL,
  };
}

/** O roteiro da ligação: o pedido, se existe no funil; senão o padrão; senão o primeiro. Nunca lança. */
export function roteiroDaLigacao(doFunil: RoteirosDoFunil, pedido: string | null | undefined): RoteiroDoFunil | null {
  return (
    doFunil.roteiros.find((r) => r.id === pedido) ??
    doFunil.roteiros.find((r) => r.id === doFunil.padraoId) ??
    doFunil.roteiros[0] ??
    null
  );
}

/**
 * `settings` com os roteiros novos, preservando o resto do funil (`lost_reasons`, a gravação e o
 * que mais estiver em `cold_call`). `cold_call.roteiro` recebe o texto do padrão: clientes antigos
 * da rota seguem lendo algo certo, e o editor de um roteiro só não perde a referência.
 */
export function comRoteiros(settings: unknown, novo: RoteirosDoFunilPayload): Record<string, unknown> {
  const base = objeto(settings);
  const atual = objeto(base.cold_call);
  const padrao = novo.roteiros.find((r) => r.id === novo.roteiro_padrao_id)!;
  return {
    ...base,
    cold_call: {
      ...atual,
      ativo: true,
      roteiro: padrao.texto,
      roteiros: novo.roteiros,
      roteiro_padrao_id: novo.roteiro_padrao_id,
    },
  };
}

/**
 * `settings` com o `PATCH /api/v1/cold-call` aplicado (o editor de um roteiro só).
 *
 * Sem `roteiros` no funil, troca o texto antigo e PRESERVA o resto de `cold_call` — antes o
 * `PATCH` gravava `{ ativo, roteiro }` e apagava qualquer outra chave do módulo em silêncio.
 * Com `roteiros`, o texto novo é o do roteiro padrão, que é o que a tela mostra na sessão; sem
 * isso o editor antigo salvaria e a fila continuaria lendo o texto velho.
 */
export function comRoteiroEditado(settings: unknown, texto: string): Record<string, unknown> {
  const atuais = roteirosDoFunil(settings);
  // Só mexe na lista quando ela JÁ existe: funil antigo continua com um `roteiro` só, sem ganhar
  // `roteiros` por causa de um salvar do editor antigo.
  const listaGravada = objeto(objeto(settings).cold_call).roteiros;
  if (Array.isArray(listaGravada) && listaGravada.length > 0 && atuais.padraoId) {
    return comRoteiros(settings, {
      roteiros: atuais.roteiros.map((r) => (r.id === atuais.padraoId ? { ...r, texto } : r)),
      roteiro_padrao_id: atuais.padraoId,
    });
  }
  const base = objeto(settings);
  return { ...base, cold_call: { ...objeto(base.cold_call), ativo: true, roteiro: texto } };
}
