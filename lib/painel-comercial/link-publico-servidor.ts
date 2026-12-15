/**
 * O link público do painel no banco: gravar (gerar/trocar), revogar e achar a
 * organização pela chave.
 *
 * GRAVAR e REVOGAR seguem a régua de `config-servidor.ts`: transação, linha da
 * organização travada (`for update`) e mudança feita sobre o `settings` que
 * está NO BANCO, só no caminho `painel_comercial.link_publico`. Assim salvar a
 * configuração do painel ao mesmo tempo não apaga o link, e gerar o link não
 * apaga a configuração (nem `enabled`).
 *
 * LIMITE CONHECIDO: a trava só protege contra quem também trava. Há gravadores de
 * `settings` que leem e regravam o objeto inteiro sem trava (por exemplo
 * `app/actions/settings/definirCorPorCanal.ts`); numa corrida de milissegundos com
 * um deles, uma troca ou revogação pode ser desfeita e a chave anterior voltar a
 * abrir. Depois de revogar por suspeita de vazamento, confira na tela que o link
 * sumiu.
 *
 * ACHAR pela chave é a única leitura sem sessão: a organização sai da LINHA
 * cujo hash bate, nunca do pedido. Chave fora do formato, hash que não bate,
 * organização que não opera e painel desligado devolvem o MESMO `null` — a
 * página pública responde o mesmo 404 para todos.
 */
import type pg from "pg";

import type { Db } from "@/lib/db";
import { ehOperante } from "@/lib/organizacao/operante";

import { CHAVE_DO_PAINEL, configDoSettings, type ConfigDoPainel } from "./config";
import { emTransacao } from "./config-servidor";
import { CHAVE_DO_LINK, FORMATO_DA_CHAVE, hashDaChave, linkPublicoDoSettings, type LinkPublico } from "./link-publico";

/**
 * Grava o link (`link`) ou o apaga (`null`), com a linha travada. Devolve se
 * havia um link antes — para a auditoria dizer "trocou" ou "revogou nada".
 */
export async function gravarLinkPublico(
  pool: pg.Pool,
  organizationId: string,
  link: LinkPublico | null,
): Promise<{ havia: boolean }> {
  return emTransacao(pool, async (client) => {
    const { rows } = await client.query<{ settings: unknown }>(
      `select settings from public.organizations where id = $1 for update`,
      [organizationId],
    );
    if (!rows[0]) throw new Error("organização não encontrada");
    const havia = linkPublicoDoSettings(rows[0].settings) !== null;
    if (link) {
      await client.query(
        `update public.organizations
            set settings = jsonb_set(
                  coalesce(settings, '{}'::jsonb),
                  array[$2::text],
                  coalesce(settings->$2, '{}'::jsonb) || jsonb_build_object($3::text, $4::jsonb),
                  true)
          where id = $1`,
        [organizationId, CHAVE_DO_PAINEL, CHAVE_DO_LINK, JSON.stringify(link)],
      );
    } else {
      // `#-` apaga o caminho e não faz nada se ele não existir.
      await client.query(
        `update public.organizations
            set settings = coalesce(settings, '{}'::jsonb) #- array[$2::text, $3::text]
          where id = $1`,
        [organizationId, CHAVE_DO_PAINEL, CHAVE_DO_LINK],
      );
    }
    return { havia };
  });
}

/** O link gravado da organização (para a tela de configuração), ou `null`. */
export async function lerLinkPublico(db: Db, organizationId: string): Promise<LinkPublico | null> {
  const linha = await db.queryOne<{ settings: unknown }>(
    `select settings from public.organizations where id = $1 limit 1`,
    [organizationId],
  );
  return linkPublicoDoSettings(linha?.settings);
}

export interface PainelPublico {
  organizationId: string;
  nome: string | null;
  timezone: string | null;
  config: ConfigDoPainel;
}

/**
 * A organização dona da chave, ou `null`. NÃO confere a capacidade
 * `painel_comercial` (isso é de `painelLigado`, que vai pelo cliente do
 * Supabase): quem chama confere as duas coisas e responde o mesmo 404.
 */
export async function organizacaoPelaChave(db: Db, chave: string): Promise<PainelPublico | null> {
  if (!FORMATO_DA_CHAVE.test(chave)) return null;
  const hash = hashDaChave(chave);
  const linha = await db.queryOne<{ id: string; nome: string | null; timezone: string | null; status: string | null; settings: unknown }>(
    `select id::text as id, display_name as nome, timezone, status, settings
       from public.organizations
      where settings->$2->$3->>'hash' = $1
      limit 1`,
    [hash, CHAVE_DO_PAINEL, CHAVE_DO_LINK],
  );
  if (!linha || !ehOperante(linha.status)) return null;
  // Conferência dupla, em JS, do que o SQL já filtrou: um link malformado no
  // banco não abre a página.
  if (linkPublicoDoSettings(linha.settings)?.hash !== hash) return null;
  return {
    organizationId: linha.id,
    nome: linha.nome,
    timezone: linha.timezone,
    config: configDoSettings(linha.settings),
  };
}
