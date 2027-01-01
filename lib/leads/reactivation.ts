import type { SupabaseClient } from "@supabase/supabase-js";

import type { createAdminClient } from "@/lib/supabase/admin";

import { portaDaAplicacao } from "@/lib/db";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { ehComercial, ehNaoComercial } from "@/lib/leads/elegibilidade-comercial";
import { logger } from "@/lib/logger";

/**
 * A PROPOSTA DE REATIVAÇÃO: nasce quando o negócio esfria, vence sozinha, e o
 * vencimento tem destino.
 *
 * ⚠️ O PRAZO É O CORAÇÃO DISTO, e a forma vale além daqui: promessa cujo fim
 * depende de outra pessoa agir NÃO É PRAZO — é condição. Sem um fallback
 * declarado, ela não é quebrada por decisão: **expira sozinha e ninguém percebe
 * que decidiu**. Aqui o fallback é o item de caixa, e ele existe justamente
 * para o vencimento não ser silêncio.
 *
 * ⚠️ E O VENCIMENTO NÃO MEXE NO BUCKET DE RISCO. O bucket mede SILÊNCIO DO
 * CLIENTE; ninguém falou com ele, então nada mudou do lado dele. A inação foi do
 * TIME, e misturar as duas coisas corromperia o significado do bucket — um
 * negócio pareceria mais frio porque a gente demorou a decidir, não porque o
 * cliente sumiu mais.
 */

/** Nasce sem rascunho de propósito — ver `propoeReativacao`. */
export interface PropostaCriada {
  id: string;
  leadId: string;
  expiresAt: Date;
}

/**
 * Propõe a reativação de um negócio que acabou de esfriar.
 *
 * ⚠️ O RASCUNHO NASCE VAZIO e o agente preenche depois. Se a proposta só
 * existisse com texto de LLM, uma indisponibilidade do provedor viraria
 * SILÊNCIO — e silêncio é exatamente a doença que esta wave existe para curar.
 * "Sem rascunho ainda" é um estado honesto que a tela sabe mostrar; "proposta
 * que não nasceu" não é estado nenhum, é ausência.
 *
 * Devolve `null` quando já existe proposta viva — o índice único parcial
 * garante no banco, e aqui a gente evita o erro em vez de tratá-lo.
 */
export async function propoeReativacao(
  admin: ReturnType<typeof createAdminClient>,
  input: {
    organizationId: string;
    leadId: string;
    /** A MESMA janela que definiu o esfriamento — ver o cabeçalho da 0082. */
    coldHours: number;
    now?: Date;
  },
): Promise<PropostaCriada | null> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + input.coldHours * 3_600_000);

  // ⚠️ NEGÓCIO SEM CONTATO NÃO RECEBE PROPOSTA, e isso não é detalhe: a
  // proposta é "retomar CONTATO", e o envio viaja por `cron_jobs`, que é
  // indexado por `contact_id`. Sem contato não há para quem enviar — a proposta
  // nasceria com um botão que não pode funcionar, e clicar nele produziria uma
  // decisão registrada sem consequência nenhuma. É a simulação de atenção pela
  // porta dos fundos.
  //
  // E não é caso de canto: 25% dos negócios não têm contato (medido na wave 6,
  // quando isso deixou o dossiê mudo). Eles continuam esfriando e aparecendo no
  // radar — o que muda é que a saída deles é humana, não automática.
  const { data: alvo } = await admin
    .from("crm_leads")
    .select("contact_id, status, nao_comercial_em")
    .eq("id", input.leadId)
    .eq("organization_id", input.organizationId)
    .maybeSingle();
  const negocio = alvo as {
    contact_id: string | null;
    status: string | null;
    nao_comercial_em: string | null;
  } | null;
  if (!negocio?.contact_id) return null;
  // Negócio já encerrado não recebe proposta. Esta leitura fecha o caso comum;
  // a corrida com o fecho é o INSERT condicionado abaixo que fecha (#6721).
  if (negocio.status !== "open") return null;
  // Nem o que a equipe marcou como não comercial (#4191): não há venda a retomar.
  if (ehNaoComercial(negocio)) return null;

  const { data: viva } = await admin
    .from("crm_lead_reactivations")
    .select("id")
    .eq("lead_id", input.leadId)
    .eq("organization_id", input.organizationId)
    .eq("status", "pending")
    .maybeSingle();
  if (viva) return null;

  // ⚠️ O INSERT É CONDICIONADO AO NEGÓCIO AINDA ABERTO (#6721).
  //
  // Ler o negócio e só então inserir deixava uma janela: se ele fosse fechado
  // entre as duas coisas, a proposta nascia `pending` num negócio já encerrado.
  // O gatilho do fecho (#6718) dispara em UPDATE de `crm_leads`; proposta que
  // nasce depois do fechamento ele não vê. Aqui quem confere o status é o
  // próprio INSERT ... SELECT: o negócio precisa estar `open`, com contato e
  // sem proposta viva. O `FOR UPDATE` segura a linha do negócio até o fim da
  // instrução — um fecho simultâneo espera, e depois ou o `WHERE` não casa
  // (fecho committou antes) ou o gatilho vê a proposta (fecho committou depois).
  //
  // `nao_comercial_em is null` fecha a mesma janela para a marcação: ou ela
  // committou antes e o `WHERE` não casa, ou espera e encerra a proposta depois.
  //
  // `on conflict do nothing` mantém a regra da corrida entre dois ticks: o
  // índice único parcial decide, e perder não é erro — é o outro tick tendo
  // criado a mesma proposta.
  const criada = await portaDaAplicacao().queryOne<{ id: string }>(
    `insert into public.crm_lead_reactivations (lead_id, organization_id, expires_at)
     select l.id, l.organization_id, $3::timestamptz
       from public.crm_leads l
      where l.id = $1::uuid
        and l.organization_id = $2::uuid
        and l.status = 'open'
        and l.nao_comercial_em is null
        and l.contact_id is not null
        and not exists (
          select 1
            from public.crm_lead_reactivations r
           where r.lead_id = l.id
             and r.status = 'pending'
        )
      for update of l
     on conflict do nothing
     returning id`,
    [input.leadId, input.organizationId, expiresAt.toISOString()],
  );
  if (!criada) return null;

  // NÃO emite atividade ao nascer: o esfriamento já emitiu `lead_cooled` no
  // mesmo instante, e duas linhas para um acontecimento só fariam a timeline
  // parecer que o sistema fala sozinho. A proposta aparece no CARD; o que vira
  // linha é a DECISÃO sobre ela — ou a falta dela, no vencimento.
  return { id: criada.id, leadId: input.leadId, expiresAt };
}

/**
 * ENCERRA A PROPOSTA VIVA — pelo MOVIMENTO do negócio, não pelo relógio.
 *
 * ⚠️ A proposta de retomada nasce do ESFRIAMENTO e só faz sentido enquanto o
 * negócio continua parado. Quando o negócio volta a andar (`lead_reactivated`)
 * ou é fechado (ganho, perdido — inclusive a transferência entre funis com
 * `moved_to_another_pipeline`), ou a equipe o marca como não comercial (#4191),
 * a pergunta "retomar?" deixa de existir: manter
 * a proposta `pending` simula atenção sobre um card que já saiu do quadro, e o
 * vencimento dela ainda abriria um item na Central (#6517).
 *
 * Encerra sem item de caixa e sem linha na timeline: o acontecimento que fecha
 * a proposta (o retorno ou o desfecho) já tem a SUA linha, e duas linhas para
 * um movimento só fariam a timeline parecer que o sistema fala sozinho.
 *
 * O status é `expired` porque o CHECK da tabela só aceita
 * pending/accepted/dismissed/expired — um status próprio (`cancelled`) exigiria
 * migration, fora desta fatia. `decided_at` é obrigatório pelo CHECK de decisão
 * datada; quem decidiu foi o movimento do negócio, não uma pessoa.
 *
 * Falha BAIXA e registrada: o negócio já andou (ou fechou) e derrubar o
 * movimento por causa da proposta seria pior do que uma proposta pendente.
 * Devolve `true` quando havia proposta viva para encerrar.
 */
export async function encerraPropostaDeReativacao(
  admin: SupabaseClient,
  input: { organizationId: string; leadId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const { data, error } = await admin
    .from("crm_lead_reactivations")
    .update({ status: "expired", decided_at: now.toISOString() })
    .eq("organization_id", input.organizationId)
    .eq("lead_id", input.leadId)
    .eq("status", "pending") // não atropela quem decidiu no mesmo instante
    .select("id");
  if (error) {
    logger.error("reativacao.encerramento_falhou", {
      organizationId: input.organizationId,
      leadId: input.leadId,
      motivo: error.message,
    });
    return false;
  }
  return (data ?? []).length > 0;
}

export interface ResultadoDoVencimento {
  vencidas: number;
  itensDeCaixa: number;
  falhasDeAtividade: number;
}

interface PropostaVencida {
  id: string;
  lead_id: string;
  organization_id: string;
  expires_at: string;
  // `title` NÃO entra: o nome do negócio é dado pessoal e este arquivo só
  // precisa do contato. O `status` entra para o vencimento saber se o negócio
  // ainda está aberto. Quem mostra o nome o resolve na leitura (#5238).
  crm_leads: {
    contact_id: string | null;
    status: string | null;
    nao_comercial_em?: string | null;
  } | null;
}

/**
 * O negócio como o aviso o cita: SÓ o id.
 *
 * `nome` e `etapa` são resolvidos ao vivo, na leitura autenticada da Central
 * (`lib/ai/inbox-destino.ts`) — nunca gravados aqui. A cascata de anonimização
 * não alcança `agent_inbox_items.negocios`, então um nome guardado aqui
 * sobreviveria ao pedido de esquecimento do titular.
 */
export type NegocioDoAviso = { id: string };

/** Ids já gravados no aviso — lidos de forma defensiva porque vêm do banco. */
function idsGuardados(bruto: unknown): string[] {
  if (!Array.isArray(bruto)) return [];
  const ids: string[] = [];
  for (const item of bruto) {
    if (!item || typeof item !== "object") continue;
    const { id } = item as Record<string, unknown>;
    if (typeof id !== "string" || id === "") continue;
    ids.push(id);
  }
  return ids;
}

function montaTextoDoAviso(
  idioma: Awaited<ReturnType<typeof idiomaDoAviso>>,
  negocios: NegocioDoAviso[],
): { title: string; body: string } {
  const total = negocios.length;
  const um = total === 1;
  return {
    // O título NÃO nomeia o negócio: nome e etapa são lidos ao vivo na Central
    // (#5238), porque jsonb gravado sobrevive à anonimização do titular. Com um
    // negócio o texto é o genérico; a leitura o nomeia quando pode vê-lo.
    title: preencher(
      um
        ? traduzir("Decida sobre um negócio parado — a sugestão de retomar venceu", idioma)
        : traduzir("Decida sobre {n} negócios parados — a sugestão de retomar venceu", idioma),
      { n: total },
    ),
    body: preencher(
      um
        ? traduzir(
            "Um negócio esfriou e a sugestão de retomar contato ficou sem resposta até o prazo. Eles saíram do quadro para não parecerem em andamento. Retomar ou encerrar — as duas são decisões; deixar como está é a única que não é.",
            idioma,
          )
        : traduzir(
            "{n} negócios esfriaram e a sugestão de retomar contato ficou sem resposta até o prazo. Eles saíram do quadro para não parecerem em andamento. Retomar ou encerrar — as duas são decisões; deixar como está é a única que não é.",
            idioma,
          ),
      { n: total },
    ),
  };
}

/**
 * Vence as propostas cujo prazo passou — o FALLBACK que impede a demanda de
 * morrer por silêncio.
 *
 * Três coisas acontecem juntas e nenhuma sozinha basta:
 *  1. a proposta sai de `pending` (some do card: acaba a simulação de atenção);
 *  2. entra uma linha na timeline (o negócio registra que ninguém decidiu —
 *     isso é acontecimento, não telemetria);
 *  3. nasce UM item de caixa com ação nomeada (a demanda ganha dono e endereço)
 *     — só para negócio ainda aberto (#6517).
 *
 * Sem a 3, "some do card" recria o problema anterior: negócio parado sem
 * ninguém sabendo. Sem a 2, o dossiê não sabe explicar por que o botão sumiu.
 */
export async function venceReativacoes(
  admin: SupabaseClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<ResultadoDoVencimento> {
  const { data, error } = await admin
    .from("crm_lead_reactivations")
    // `crm_leads` pelo `contact_id` (vínculo da atividade) e pelo `status`
    // (só negócio ainda aberto gera aviso). O TÍTULO do negócio não é lido
    // aqui: ele é dado pessoal e quem o mostra o resolve na leitura (#5238).
    .select("id, lead_id, organization_id, expires_at, crm_leads(contact_id, status, nao_comercial_em)")
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .lt("expires_at", now.toISOString());
  if (error) throw new Error(`vencimento de reativação: ${error.message}`);

  const vencidas = (data ?? []) as unknown as PropostaVencida[];
  const r: ResultadoDoVencimento = { vencidas: 0, itensDeCaixa: 0, falhasDeAtividade: 0 };
  if (vencidas.length === 0) return r;

  const expiradas: PropostaVencida[] = [];
  for (const p of vencidas) {
    // `decided_at` preenchido porque o CHECK exige: status não-pendente sem
    // data seria registro que não sabe dizer quando aconteceu. Vencer É uma
    // decisão — a do relógio, na ausência da humana.
    const { error: upErr } = await admin
      .from("crm_lead_reactivations")
      .update({ status: "expired", decided_at: now.toISOString() })
      .eq("id", p.id)
      .eq("status", "pending"); // não atropela quem decidiu no mesmo instante
    if (upErr) continue;
    r.vencidas += 1;

    // ⛔ NEGÓCIO JÁ FECHADO NÃO É NEGÓCIO PARADO. Proposta vencida de negócio
    // que saiu de `open` (ganho, perdido — inclusive pela transferência entre
    // funis com `moved_to_another_pipeline`) não entra no item da Central: o
    // aviso só existe para o negócio que ainda está de pé; alarmar sobre card
    // já fechado ensina o operador a ignorar o aviso que precisa ser ouvido.
    // A linha da timeline continua para TODOS (item 2 do cabeçalho): ela não
    // alarma ninguém e é o que explica por que o botão de retomar sumiu.
    //
    // O status continua `expired` porque o CHECK da tabela só aceita
    // pending/accepted/dismissed/expired: um status próprio (`cancelled`)
    // exigiria alargar o CHECK numa migration, fora desta fatia.
    //
    // Negócio não comercial (#4191) também fica fora do aviso. Marcar já
    // encerra a proposta; isto é para a que ficou pendente de antes dessa regra.
    if (p.crm_leads?.status === "open" && ehComercial(p.crm_leads)) expiradas.push(p);

    const atividade = await emitLeadActivity(admin, {
      organizationId,
      leadId: p.lead_id,
      contactId: p.crm_leads?.contact_id ?? null,
      type: "reactivation_expired",
      sourceModule: "crm",
      sourceId: p.lead_id,
      actor: { type: "webhook_source", id: "reactivation-watcher" },
      // Nomeia o que aconteceu, não o conteúdo da proposta: o reason vai para a
      // tela, e a regra do §9 vale igual aqui.
      reason: "A sugestão de retomar contato venceu sem decisão",
      payload: { proposta_id: p.id, expires_at: p.expires_at },
    });
    if (!atividade.ok) {
      r.falhasDeAtividade += 1;
      await registraFalhaDeAtividade(admin, {
        organizationId,
        leadId: p.lead_id,
        tipo: "reactivation_expired",
        origem: "lib/leads/reactivation.venceReativacoes",
        erro: atividade.error,
      });
    }
  }

  if (expiradas.length > 0) {
    // UM item para o lote, não um por proposta: cinquenta avisos idênticos são
    // o mesmo ruído de cinquenta itens do acervo. E reusa o item aberto se já
    // houver — item que se duplica ao reprocessar é a praga que ele evita.
    const { data: jaAberto } = await admin
      .from("agent_inbox_items")
      .select("id, ref_kind, ref_id, negocios")
      .eq("organization_id", organizationId)
      .eq("kind", "reactivation_expired")
      .eq("status", "open")
      .maybeSingle();
    // A Central mostra o texto como foi gravado: o aviso nasce no idioma da organização.
    const idioma = await idiomaDoAviso(admin, organizationId);
    // SÓ o id: nome e etapa do negócio são lidos ao vivo na Central (#5238).
    const novos = expiradas.map<NegocioDoAviso>((p) => ({ id: p.lead_id }));

    if (!jaAberto) {
      const { title, body } = montaTextoDoAviso(idioma, novos);
      const unico = novos.length === 1 ? novos[0] : undefined;
      const { data: item } = await admin
        .from("agent_inbox_items")
        .insert({
          organization_id: organizationId,
          kind: "reactivation_expired",
          severity: "warn",
          title,
          body,
          // Um único negócio leva direto a ele ("Abrir negócio"); vários listam
          // cada um e mantêm o link para o Radar. `negocios` guarda os IDS nos
          // dois casos — o aviso diz QUAL negócio o gerou, e o nome sai da
          // leitura autenticada, nunca daqui.
          ref_kind: unico ? "lead" : "organization",
          ref_id: unico ? unico.id : organizationId,
          negocios: novos,
        })
        .select("id")
        .maybeSingle();
      if (item) r.itensDeCaixa = 1;
    } else {
      const aberto = jaAberto as {
        id: string;
        ref_kind: string | null;
        ref_id: string | null;
        negocios?: unknown;
      };
      // O aviso aberto nasceu com um negócio só (formato antigo) ou com a lista
      // gravada. Os dois entram na MESMA lista para o aviso reusado contar todos
      // — trocar a identidade sem perder o que já estava lá.
      const idsAnteriores = (() => {
        const gravados = idsGuardados(aberto.negocios);
        if (gravados.length > 0) return gravados;
        return aberto.ref_kind === "lead" && aberto.ref_id ? [aberto.ref_id] : [];
      })();
      const ids = [...new Set([...idsAnteriores, ...novos.map((negocio) => negocio.id)])];
      if (ids.length > idsAnteriores.length) {
        const lista: NegocioDoAviso[] = ids.map((id) => ({ id }));
        const { title, body } = montaTextoDoAviso(idioma, lista);
        const unico = lista.length === 1 ? lista[0] : undefined;
        await admin
          .from("agent_inbox_items")
          .update({
            ref_kind: unico ? "lead" : "organization",
            ref_id: unico ? unico.id : organizationId,
            title,
            body,
            negocios: lista,
          })
          .eq("id", aberto.id);
      }
    }
  }

  return r;
}
