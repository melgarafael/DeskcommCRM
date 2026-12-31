/**
 * Épico Operação Visível (F1) — central de avisos do agente.
 * GET → agent_inbox_items da org (default: abertos). Abertos: os mais graves
 * primeiro e, entre iguais, os mais recentes; resolvidos/todos: mais recente
 * primeiro (é histórico, não fila).
 * Itens de plataforma (organization_id null) são do operador do sistema, não
 * do tenant — nunca entram aqui.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lerAvisosEmJanelas } from "@/lib/ai/avisos-em-janelas";
import { PAPEL_MINIMO_DA_CENTRAL, resolverDestinosDosAvisos } from "@/lib/ai/inbox-destino";
import { resolverNegocioDosAvisos } from "@/lib/ai/inbox-negocio";
import { anexarLinkDePagamento } from "@/lib/cobranca/central";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/** Ordem da fila aberta: a camada de cima sai inteira antes da seguinte. */
const GRAVIDADES = ["critical", "warn", "info"] as const;

const querySchema = z.object({
  status: z.enum(["open", "ack", "resolved", "all"]).default("open"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Quantas janelas de avisos examinar (`AVISOS_POR_JANELA` cada). */
  alcance: z.coerce.number().int().min(1).max(8).default(1),
});

const COLUNAS = "id, kind, severity, title, body, ref_kind, ref_id, negocios, status, created_at";
interface AvisoLido {
  id: string;
  kind: string;
  severity: string;
  title: string;
  body: string | null;
  ref_kind: string | null;
  ref_id: string | null;
  negocios: unknown;
  status: string;
  created_at: string;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole(PAPEL_MINIMO_DA_CENTRAL, { requestId, resource: "agent_inbox_items" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { org } = authz;

  const parsed = querySchema.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const { status, limit, alcance } = parsed.data;

  // A sessão lê: o aviso de um cliente segue a visibilidade do que aponta (`fn_aviso_ao_alcance`).
  const leitor = await createClient();
  const admin = createAdminClient();
  const ler = <T,>(
    estado: string | null,
    severity: string | undefined,
    opcoes: { colunas: string; janelas: number; parar?: number },
  ) =>
    lerAvisosEmJanelas<T>(
      { sessao: leitor, admin },
      { orgId: org.orgId, userId: authz.user.id, status: estado, severity },
      opcoes,
    );

  // Ordenar em memória os N mais recentes esconderia um crítico mais antigo que não
  // coube nos N: a fila aberta é lida POR CAMADA de gravidade. A mesma leitura dá a
  // lista e a contagem.
  const naFilaAberta = status === "open";
  const [abertos, historico] = await Promise.all([
    Promise.all(
      GRAVIDADES.map((g) =>
        ler<AvisoLido>(
          "open",
          g,
          naFilaAberta ? { colunas: COLUNAS, janelas: alcance } : { colunas: "id", janelas: 1 },
        ),
      ),
    ),
    naFilaAberta
      ? null
      : ler<AvisoLido>(status === "all" ? null : status, undefined, {
          colunas: COLUNAS,
          janelas: alcance,
          parar: limit,
        }),
  ]);
  const daLista = historico ? [historico] : abertos;
  // Leitura que falhou não é zero aviso. O erro do banco vai para o log (#6861).
  const erro = [...abertos, ...daLista].find((l) => l.erro)?.erro;
  if (erro) {
    return fail("internal_error", t("Falha ao carregar os avisos."), 500, { requestId, causa: erro });
  }
  const data = daLista.flatMap((l) => l.linhas).slice(0, limit);
  const contagem = {
    open_count: abertos.reduce((soma, l) => soma + l.linhas.length, 0),
    /** Há avisos abertos além dos examinados: a contagem é um piso. */
    open_count_parcial: abertos.some((l) => !l.completo),
    /** A lista não encheu e ainda há avisos mais antigos por examinar. */
    mais_antigos: data.length < limit && daLista.some((l) => !l.completo),
  };

  // O idioma é o de QUEM LÊ: o título do aviso de negócio parado é montado aqui,
  // com o nome do negócio resolvido ao vivo (o aviso não guarda nome — #5238).
  const comDestino = await resolverDestinosDosAvisos(leitor, org.orgId, org.role, data, authz.user.idioma);
  // #5351: a tarefa e a conversa do negócio são traduzidas aqui, no lote, para
  // que a tela agrupe avisos E tarefas do mesmo negócio. A lista continua 1:1
  // com `agent_inbox_items` — o sino e o som leem esta mesma resposta.
  const comNegocio = await resolverNegocioDosAvisos(leitor, org.orgId, comDestino);
  const items = await anexarLinkDePagamento(admin, org.orgId, org.role, comNegocio);
  return ok({ items, ...contagem }, { requestId });
}
