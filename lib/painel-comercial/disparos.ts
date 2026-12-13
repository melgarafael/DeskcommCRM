/**
 * OS DISPAROS NO PAINEL COMERCIAL — enviados, entregues, lidos e respondidos.
 *
 * Fonte: as Campanhas do produto (`campaigns` + `campaign_recipients`), que já
 * guardam por destinatário `sent_at`, `delivered_at`, `read_at` e `replied_at`
 * (o status de entrega vem do WhatsApp e é gravado pelo envio da campanha).
 * Régua e onda saem do NOME da campanha: `<prefixo><valor>` com os prefixos
 * da configuração (padrão `regua-` e `onda-`), p.ex. "regua-reativacao onda-1".
 * Campanha sem o prefixo cai em "sem régua" / "sem onda".
 *
 * Só agregados por campanha saem do SQL: nenhum destinatário, endereço ou texto.
 */
import type { Db } from "@/lib/db";

import type { ConfigDoPainel } from "./config";
import type { JanelaDoPainel } from "./funil";

export interface CampanhaDeDisparo {
  campanha_id: string;
  nome: string;
  enviados: number;
  entregues: number;
  lidos: number;
  respondidos: number;
}

export interface LinhaDeDisparo {
  valor: string;
  enviados: number;
  entregues: number;
  lidos: number;
  respondidos: number;
  /** respondidos ÷ enviados; `null` sem envio. */
  taxa_de_resposta: number | null;
}

export interface ResumoDosDisparos extends LinhaDeDisparo {
  por_regua: LinhaDeDisparo[];
  por_onda: LinhaDeDisparo[];
  por_campanha: LinhaDeDisparo[];
}

export const SEM_REGUA = "sem régua";
export const SEM_ONDA = "sem onda";

/** O valor depois do prefixo no nome (`regua-reativacao` → `reativacao`), ou `null`. */
export function marcadorNoNome(nome: string, prefixo: string): string | null {
  const p = prefixo.trim().toLowerCase();
  if (!p) return null;
  const escapado = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const achado = nome.toLowerCase().match(new RegExp(`${escapado}([\\p{L}\\p{N}_-]+)`, "u"));
  return achado?.[1] ?? null;
}

function soma(valor: string, campanhas: CampanhaDeDisparo[]): LinhaDeDisparo {
  const t = campanhas.reduce(
    (s, c) => ({
      enviados: s.enviados + c.enviados,
      entregues: s.entregues + c.entregues,
      lidos: s.lidos + c.lidos,
      respondidos: s.respondidos + c.respondidos,
    }),
    { enviados: 0, entregues: 0, lidos: 0, respondidos: 0 },
  );
  return { valor, ...t, taxa_de_resposta: t.enviados ? t.respondidos / t.enviados : null };
}

function agrupar(campanhas: CampanhaDeDisparo[], chave: (c: CampanhaDeDisparo) => string): LinhaDeDisparo[] {
  const grupos = new Map<string, CampanhaDeDisparo[]>();
  for (const c of campanhas) grupos.set(chave(c), [...(grupos.get(chave(c)) ?? []), c]);
  return [...grupos.entries()].map(([v, cs]) => soma(v, cs)).sort((a, b) => b.enviados - a.enviados);
}

export function agregarDisparos(campanhas: CampanhaDeDisparo[], cfg: ConfigDoPainel["disparos"]): ResumoDosDisparos {
  return {
    ...soma("total", campanhas),
    por_regua: agrupar(campanhas, (c) => marcadorNoNome(c.nome, cfg.prefixo_regua) ?? SEM_REGUA),
    por_onda: agrupar(campanhas, (c) => marcadorNoNome(c.nome, cfg.prefixo_onda) ?? SEM_ONDA),
    por_campanha: agrupar(campanhas, (c) => c.nome),
  };
}

/** Por campanha, os destinatários cujo ENVIO caiu no período. */
export async function lerDisparos(db: Db, organizationId: string, janela: JanelaDoPainel): Promise<CampanhaDeDisparo[]> {
  return db.query<CampanhaDeDisparo>(
    `select c.id::text as campanha_id, c.name as nome,
            count(*)::int as enviados,
            count(r.delivered_at)::int as entregues,
            count(r.read_at)::int as lidos,
            count(r.replied_at)::int as respondidos
       from public.campaign_recipients r
       join public.campaigns c on c.id = r.campaign_id and c.organization_id = r.organization_id
      where r.organization_id = $1
        and r.sent_at >= $2::timestamptz and r.sent_at < $3::timestamptz
      group by c.id, c.name`,
    [organizationId, janela.inicio.toISOString(), janela.fim.toISOString()],
  );
}
