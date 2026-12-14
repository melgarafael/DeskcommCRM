/**
 * O DADO QUE O CLIENTE DISSE — proposto, nunca gravado (spec 17 §4b).
 *
 * ─── A EXCEÇÃO MEDIDA (#2593): TELEFONE DE FICHA VAZIA ──────────────────────
 *
 * Um cadastro SEM telefone não recebe o lembrete de agendamento: o
 * `agenda-reminder` pula com o motivo `sem_telefone`
 * (`app/api/v1/cron/agenda-reminder/route.ts:698`) e, numa operação sem
 * ninguém dedicado ao sistema, a fila de propostas nunca é aberta — medido na
 * issue: 4 reservas, 0 lembretes. Por isso o TELEFONE de ficha vazia pode ser
 * GRAVADO NA HORA, em E.164, com trilha de auditoria.
 *
 * ⚠️ E SÓ COM O INTERRUPTOR DA ORGANIZAÇÃO LIGADO (item 1 do CR da #2593).
 * `organizations.settings.crm.telefone_de_ficha_vazia` nasce DESLIGADO em toda
 * instalação, e quem lê é `lerTelefoneDeFichaVazia` (falha lê como desligado).
 * Desligado, esta função faz EXATAMENTE o que fazia antes desta entrega: o
 * número vira proposta. Sem isso, toda instalação que atualizasse passaria a
 * gravar sem decisão humana e a regra da spec 17 §4b ("o dado ouvido é
 * proposto, não gravado") mudaria por decurso de atualização — não por opção
 * de quem opera.
 *
 * O que esta exceção NÃO abre: número existente nunca é substituído (a trava é
 * `phone_number is null` DENTRO do UPDATE — a mesma leitura que a rota de
 * decisão usa no `status pending`), nenhum outro campo grava sem decisão
 * humana, e valor que não vira E.164 continua só como proposta.
 *
 * ─── O ESPELHO: E-MAIL DE FICHA VAZIA ───────────────────────────────────────
 *
 * A mesma exceção, com interruptor PRÓPRIO
 * (`organizations.settings.crm.email_de_ficha_vazia`, também desligado por
 * padrão; `lerEmailDeFichaVazia`): e-mail válido em ficha SEM e-mail é gravado
 * na hora, com a trava `email is null` DENTRO do UPDATE, o mesmo merge de
 * `consent` e as mesmas duas trilhas. E-mail que SUBSTITUIRIA outro, e-mail de
 * outro contato (23505), corrida perdida e erro continuam virando proposta. Não
 * há evento: o PATCH da ficha não emite nenhum ao ganhar e-mail.
 *
 * ⚠️ E O E-MAIL TEM UMA EXIGÊNCIA A MAIS QUE O TELEFONE: só é gravado quando
 * APARECE NA MENSAGEM DE ENTRADA DO TURNO (`dados.mensagemDoTurno`, que só a
 * ferramenta com a prova de origem do runtime passa — a mesma do nome). Sem
 * turno comprovado (token externo, outro job) ou sem o e-mail no texto do
 * cliente, o desfecho é a proposta de sempre: o modelo não grava e-mail
 * inventado nem um que não foi dito nesta mensagem.
 *
 * A gravação deixa DUAS trilhas, e elas são diferentes de propósito:
 * a auditoria `contact.field_auto_applied` (quem audita) e a atividade
 * `contact_field_auto_applied` na timeline do contato (quem opera, e que só tem
 * `crm_lead_activities` para ler) — `registrarTelefoneAplicadoNaTimeline`.
 *
 * A regra de negócio da fila, separada do wire da ferramenta pelo mesmo motivo
 * de `propoeReativacao`: quem decide se uma proposta pode nascer é esta função,
 * e ela precisa ser exercitável sem passar pelo MCP.
 *
 * ═══ O QUE ESTA PEÇA RECUSA, E POR QUÊ ═══
 *
 * Recusar cedo é o trabalho principal aqui. Uma proposta que não deveria ter
 * nascido custa atenção humana — e atenção gasta com ruído é o que faz uma fila
 * de confirmação virar um botão que todo mundo aprova sem ler.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  lerEmailDeFichaVazia,
  lerTelefoneDeFichaVazia,
  registrarEmailAplicadoNaTimeline,
  registrarTelefoneAplicadoNaTimeline,
} from "@/lib/contacts/telefone-aplicado";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { PHONE_REGEX } from "@/lib/schemas/contacts";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizePhoneBR } from "@/lib/webhooks/inbound";

import { emailApareceNaMensagem } from "./email-informado";

/**
 * Os campos que a IA pode propor. Fechado, e igual ao CHECK de
 * `contact_field_proposals.campo` — a 0123 nasceu com três, e a 0412 (issue
 * #1546) acrescentou `birthdate`. As DUAS listas têm de andar juntas: o que o
 * código aceita e o que o banco aceita é a mesma fronteira vista de lados
 * diferentes, e divergir faria a proposta nascer aqui e morrer em 23514 na
 * confirmação — com o erro aparecendo para quem não causou.
 */
export const CAMPOS_PROPONIVEIS = ["email", "name", "phone_number", "birthdate"] as const;
export type CampoProponivel = (typeof CAMPOS_PROPONIVEIS)[number];

export type MotivoSemProposta =
  | "contato_nao_encontrado"
  | "contato_anonimizado" // L-04: dado de quem exerceu o esquecimento não volta
  | "valor_invalido"
  | "valor_igual_ao_atual" // nada a decidir
  | "ja_existe_proposta"
  | "erro";

export type ResultadoDaProposta =
  | { criada: true; id: string; valorAnterior: string | null }
  | { criada: false; motivo: MotivoSemProposta; detalhe?: string }
  /**
   * #2593 — o telefone de ficha vazia NÃO virou proposta: foi GRAVADO, em
   * E.164. Motivo fora de `MotivoSemProposta` de propósito: quem lê o tipo
   * precisa ver que este desfecho tem `telefone` e que ele não é uma recusa.
   */
  | { criada: false; motivo: "aplicado_automaticamente"; telefone: string }
  /**
   * O mesmo desfecho para o E-MAIL de ficha vazia: GRAVADO, já normalizado
   * (sem espaços nas pontas, em minúsculas). Variante própria, e não um campo
   * opcional na de cima: quem lê distingue as duas por `"email" in r`, e o
   * formato do desfecho do telefone fica exatamente como era.
   */
  | { criada: false; motivo: "aplicado_automaticamente"; email: string };

export interface DadosDaProposta {
  organizationId: string;
  contactId: string;
  campo: CampoProponivel;
  valor: string;
  /** O que a pessoa escreveu. Sem isto, confirmar é um ato de fé. */
  trecho?: string | null;
  conversationId?: string | null;
  messageId?: string | null;
  agentId?: string | null;
  /** Dias até vencer. Proposta sem prazo vira badge permanente. */
  diasDePrazo?: number;
  /**
   * O texto da mensagem de ENTRADA do turno, relido no banco por quem tem a
   * prova de origem do runtime (`origemConfiavelDoNome` + `lerMensagemDoTurno`).
   * NUNCA o `trecho` do modelo. É o que autoriza a escrita automática do
   * e-mail; quem não tem turno comprovado simplesmente não passa — e o e-mail
   * vira proposta.
   *
   * É função, e não texto, para a leitura só acontecer quando a opção da
   * organização está ligada: desligada (o padrão), nenhuma consulta a mais.
   */
  mensagemDoTurno?: (() => Promise<string | null>) | null;
}

/** Prazo padrão. Uma semana é tempo de alguém abrir o CRM sem ser incômodo. */
const PRAZO_PADRAO_DIAS = 7;

/**
 * Validação por campo — a fronteira entre "o cliente disse" e "vai para o banco".
 *
 * Deliberadamente MODESTA: valida FORMA, não veracidade. Um e-mail sintaticamente
 * válido pode ser mentira, e nenhuma regex resolve isso — quem resolve é a
 * pessoa que confirma. Prometer mais aqui daria falsa segurança a quem aprova.
 */
export function valorAceitavel(campo: CampoProponivel, valor: string): boolean {
  const v = valor.trim();
  if (v === "" || v.length > 200) return false;

  if (campo === "email") {
    // Mesmo critério do CHECK `contacts_email_format`: tem arroba e ponto no
    // domínio. Divergir dele faria a proposta ser aceita aqui e explodir na
    // confirmação, com o erro aparecendo para quem não causou.
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  }
  if (campo === "phone_number") {
    const digitos = v.replace(/\D/g, "");
    return digitos.length >= 8 && digitos.length <= 15;
  }
  if (campo === "birthdate") {
    // MESMA forma que `contactPatchSchema` exige de `birthdate` (`AAAA-MM-DD`),
    // mais o calendário de verdade: `1990-02-30` tem a forma e não existe, e a
    // ficha grava a data que o cron `contact-birthdays` nunca acionaria. E não
    // pode estar no futuro — data que ainda vai acontecer não é nascimento, e a
    // automação de parabéns correria atrás de um aniversário que ainda não deu.
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return false;
    const [, a, mo, d] = m;
    const ano = Number(a);
    const mes = Number(mo);
    const dia = Number(d);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    const existe =
      data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia;
    return existe && data.getTime() <= Date.now();
  }
  // name: só recusa o que claramente não é nome de gente. A guarda forte é a
  // confirmação humana; ser rígido aqui recusaria nome legítimo, que é pior.
  return v.length >= 2 && !/^\d+$/.test(v);
}

/**
 * O telefone que a pessoa escreveu, em **E.164** — ou `null` quando não dá
 * para gravar com segurança (issue #2593).
 *
 * A regra é a da CASA: `normalizePhoneBR` (`lib/webhooks/inbound.ts`), a mesma
 * que a ingestão de webhook e a importação de planilha usam — 10 ou 11 dígitos
 * sem DDI são DDD + número e ganham `+55`, quem já vem com `+` é respeitado,
 * e o resto devolve `null`. Reusar em vez de reescrever é o ponto: uma segunda
 * implementação é como `+119****8888` nasceu, e um `+11` é os Estados Unidos.
 *
 * O `+` entre 8 e 15 dígitos é a MESMA fronteira do CHECK
 * `contacts_phone_e164_format` (baseline.sql) e do `PHONE_REGEX` do
 * `contactPatchSchema` — divergir faria a gravação passar aqui e morrer no
 * banco, com o erro aparecendo para quem não causou.
 */
export function telefoneE164(valor: string): string | null {
  const e164 = normalizePhoneBR(valor);
  if (!e164 || !PHONE_REGEX.test(e164)) return null;
  return e164;
}

/** Normaliza para comparar com o que já está gravado. */
function normalizar(campo: CampoProponivel, valor: string): string {
  const v = valor.trim();
  if (campo === "email") return v.toLowerCase();
  if (campo === "phone_number") return `+${v.replace(/\D/g, "")}`;
  return v;
}

/**
 * Registra a proposta. **Não grava em `contacts`** — esse é o ponto.
 */
export async function proporDadoDoContato(
  db: ReturnType<typeof createAdminClient>,
  dados: DadosDaProposta,
): Promise<ResultadoDaProposta> {
  const { organizationId, contactId, campo } = dados;

  if (!valorAceitavel(campo, dados.valor)) {
    return { criada: false, motivo: "valor_invalido" };
  }
  const valor = normalizar(campo, dados.valor);

  const { data: contato, error: erroContato } = await db
    .from("contacts")
    // `consent` entra aqui porque aplicar o telefone grava a BASE LEGAL no
    // mesmo ato, com o MESMO merge por finalidade que a rota de confirmação
    // faz — ler sem ele forçaria substituir o mapa inteiro e apagar
    // `marketing`/`profiling` de quem já tinha dado.
    .select("id,is_anonymized,email,name,phone_number,birthdate,consent")
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();

  if (erroContato) return { criada: false, motivo: "erro", detalhe: erroContato.message.slice(0, 120) };
  if (!contato) return { criada: false, motivo: "contato_nao_encontrado" };

  // L-04, exceção "Nenhuma": quem exerceu o direito ao esquecimento não recebe
  // dado de volta pela porta dos fundos. A proposta nem chega a existir — e o
  // gatilho da 0123 cobre o caso de a anonimização acontecer DEPOIS.
  if ((contato as { is_anonymized?: boolean }).is_anonymized === true) {
    return { criada: false, motivo: "contato_anonimizado" };
  }

  const atual = ((contato as Record<string, unknown>)[campo] as string | null) ?? null;
  if (atual !== null && normalizar(campo, atual) === valor) {
    // Não há decisão a tomar. Sem esta recusa, o cliente repetir o próprio
    // e-mail encheria a fila de propostas que confirmam o que já é verdade.
    return { criada: false, motivo: "valor_igual_ao_atual" };
  }

  // ── #2593: TELEFONE DE FICHA VAZIA VIRA ESCRITA, NÃO FILA ─────────────────
  //
  // Só TELEFONE, só ficha SEM número, só valor que vira E.164 — E só com a
  // opção da organização LIGADA. Quem JÁ tem número nem chega aqui (`atual` não
  // é vazio) — trocar telefone continua exigindo decisão humana, e nome e
  // nascimento continuam só como proposta aqui (o e-mail tem o ramo próprio,
  // com a opção própria, logo abaixo).
  //
  // ⚠️ A ORDEM DAS DUAS CONDIÇÕES É O DESENHO: o interruptor é lido DEPOIS de
  // as condições de dado se cumprirem (para não custar uma leitura de
  // `organizations` em proposta de nome, de nascimento ou de troca de número)
  // e ANTES do UPDATE. Desligado — que é o padrão de toda instalação —, o
  // fluxo cai direto na proposta de sempre.
  if (campo === "phone_number" && !atual?.trim()) {
    const e164 = telefoneE164(dados.valor);
    if (e164 && (await lerTelefoneDeFichaVazia(db, organizationId))) {
      const gravado = await gravarTelefoneDeFichaVazia(db, {
        organizationId,
        contactId,
        telefone: e164,
        consentAtual: ((contato as Record<string, unknown>).consent as Record<string, unknown> | null) ?? null,
      });
      // Só o UPDATE que casou UMA linha encerra aqui. Os outros desfechos —
      // telefone de OUTRO contato vivo (índice `uniq_contacts_org_phone` →
      // 23505), corrida perdida (0 linhas: alguém preencheu entre a leitura e
      // a escrita) e erro de banco — caem na proposta de sempre: a informação
      // não se perde e ninguém é sobrescrito.
      if (gravado) {
        // O RASTRO VISÍVEL (item 2 do CR): o número já está na ficha quando
        // esta chamada acontece, e ela nunca lança — rastro não desfaz a
        // escrita que descreve. Sem ela, o número entraria no cadastro sem
        // nada na tela do contato explicando de onde veio.
        await registrarTelefoneAplicadoNaTimeline(db, {
          organizationId,
          contactId,
          telefone: e164,
          agentId: dados.agentId ?? null,
          trecho: dados.trecho ?? null,
        });
        return { criada: false, motivo: "aplicado_automaticamente", telefone: e164 };
      }
    }
  }

  // ── E-MAIL DE FICHA VAZIA: O ESPELHO DO RAMO ACIMA ────────────────────────
  //
  // Só E-MAIL, só ficha SEM e-mail — E só com a opção PRÓPRIA da organização
  // LIGADA. O valor já passou pela régua de forma (`valorAceitavel`, a mesma do
  // CHECK `contacts_email_format`) e o que se grava é o normalizado, igual ao
  // que a confirmação humana gravaria (`valor_proposto`). Quem JÁ tem e-mail
  // nem chega aqui: trocar continua exigindo decisão humana.
  //
  // A ordem é a mesma do telefone: o interruptor é lido DEPOIS de as condições
  // de dado se cumprirem e ANTES do UPDATE — o que custa UMA leitura de
  // `organizations` por proposta de e-mail em ficha vazia feita dentro de um
  // turno (e nenhuma fora dele). Desligado — o padrão —, o fluxo cai direto na
  // proposta de sempre.
  //
  // E a exigência que o telefone não tem: o e-mail precisa APARECER na
  // mensagem de entrada do turno. Sem `mensagemDoTurno` (chamada fora de um
  // turno comprovado), com a leitura falhando ou sem o e-mail no texto do
  // cliente, nada é gravado.
  if (campo === "email" && !atual?.trim() && dados.mensagemDoTurno) {
    if (
      (await lerEmailDeFichaVazia(db, organizationId)) &&
      (await emailEstaNaMensagemDoTurno(valor, dados.mensagemDoTurno))
    ) {
      const gravado = await gravarEmailDeFichaVazia(db, {
        organizationId,
        contactId,
        email: valor,
        consentAtual: ((contato as Record<string, unknown>).consent as Record<string, unknown> | null) ?? null,
      });
      // Só o UPDATE que casou UMA linha encerra aqui. E-mail de OUTRO contato
      // vivo (índice `uniq_contacts_org_email` → 23505), corrida perdida (0
      // linhas) e erro de banco caem na proposta de sempre.
      if (gravado) {
        // O rastro visível, como o do telefone: nunca lança, e não desfaz a
        // escrita que descreve.
        await registrarEmailAplicadoNaTimeline(db, {
          organizationId,
          contactId,
          email: valor,
          agentId: dados.agentId ?? null,
          trecho: dados.trecho ?? null,
        });
        return { criada: false, motivo: "aplicado_automaticamente", email: valor };
      }
    }
  }

  const expiraEm = new Date(
    Date.now() + (dados.diasDePrazo ?? PRAZO_PADRAO_DIAS) * 24 * 3600_000,
  ).toISOString();

  const { data: criada, error } = await db
    .from("contact_field_proposals")
    .insert({
      organization_id: organizationId,
      contact_id: contactId,
      campo,
      valor_proposto: valor,
      // O `from` da L-06, capturado no nascimento: quem decide vê os dois lados,
      // e não precisa confiar que o valor anterior ainda estará lá depois.
      valor_anterior: atual,
      trecho: dados.trecho ?? null,
      conversation_id: dados.conversationId ?? null,
      message_id: dados.messageId ?? null,
      proposed_by_agent_id: dados.agentId ?? null,
      expires_at: expiraEm,
    })
    .select("id")
    .single();

  if (error) {
    // 23505 = o índice único parcial da 0123. Não é falha: é a idempotência
    // funcionando. A IA vai propor o mesmo e-mail em dez mensagens seguidas, e
    // quem barra é o BANCO — `where not exists` seria check-then-act, e dois
    // turnos concorrentes passariam pela janela.
    if ((error as { code?: string }).code === "23505") {
      return { criada: false, motivo: "ja_existe_proposta" };
    }
    return { criada: false, motivo: "erro", detalhe: error.message.slice(0, 120) };
  }

  return { criada: true, id: (criada as { id: string }).id, valorAnterior: atual };
}

/**
 * A ESCRITA de #2593 — e a TRAVA que impede sobrescrever.
 *
 * Um UPDATE só, com `phone_number is null` DENTRO dele: não é "ler e depois
 * decidir" (check-then-act, com a janela aberta entre os dois passos), é o
 * banco recusando a escrita se a ficha ganhou número nesse meio tempo. É a
 * mesma forma da rota de decisão, que põe `eq("status","pending")` no UPDATE
 * justamente para não aplicar em nome de quem clicou uma decisão encerrada.
 *
 * `consent` entra no MESMO ato, em merge por finalidade — a base legal é o que
 * a rota de confirmação grava ao aceitar (spec 17 §4b, L-05 transactional: dado
 * que a pessoa digitou espontaneamente num atendimento que ELA iniciou), e um
 * `update` solto aqui sem ela apagaria `marketing`/`profiling` de quem já tinha.
 *
 * `updated_at` não vem neste patch: `trg_contacts_updated_at` (BEFORE UPDATE
 * em `contacts`) já carimba — o handler de contatos põe a coluna à mão por
 * redundância, não porque o trigger falte.
 *
 * @returns `true` só quando UMA linha foi gravada.
 */
async function gravarTelefoneDeFichaVazia(
  db: SupabaseClient,
  p: {
    organizationId: string;
    contactId: string;
    telefone: string;
    consentAtual: Record<string, unknown> | null;
  },
): Promise<boolean> {
  const { data, error } = await db
    .from("contacts")
    .update({
      phone_number: p.telefone,
      consent: {
        ...(p.consentAtual ?? {}),
        transactional: {
          granted: true,
          granted_at: new Date().toISOString(),
          source: "informado pelo titular em atendimento; aplicado automaticamente sem decisão humana",
        },
      },
    })
    .eq("organization_id", p.organizationId)
    .eq("id", p.contactId)
    .is("phone_number", null)
    // As guardas de CONTATO também vão DENTRO do UPDATE, como no SQL do nome
    // (`lib/contacts/nome-informado.ts`): a leitura confere a anonimização, mas
    // entre ela e a escrita o contato pode ter sido anonimizado, bloqueado ou
    // fundido em outro — e dado novo não entra em nenhum dos três.
    .eq("is_anonymized", false)
    .eq("is_blocked", false)
    .is("is_merged_into", null)
    .select("id");

  if (error) return false;
  // A MESMA régua que quem chama usa para decidir o desfecho: só o UPDATE que
  // casou UMA linha. A corrida perdida (0 linhas), o 23505 e o erro de banco
  // caem fora — nada aconteceu, nada é anunciado.
  if (!Array.isArray(data) || data.length !== 1) return false;

  // ── #3283: O GATILHO TAMBÉM SAI DAQUI ─────────────────────────────────────
  //
  // O PATCH da ficha emite `contact.phone_added`
  // (`app/api/v1/contacts/_handler.ts`) e este caminho — o telefone que a
  // CAPTURA AUTOMÁTICA grava — ficava MUDO: a regra "Quando um contato ganhar
  // um telefone" não rodava aqui, sem run, sem erro e sem nada na tela. O fato
  // é o MESMO (a ficha estava sem número e passou a ter um), então o evento é o
  // mesmo — mesmo tipo, mesma entidade, mesmo payload, e DEPOIS do UPDATE.
  //
  // A ORDEM não é estética: `checarGuardasDeContato` mata com `no_phone` (sem
  // nova tentativa) quem chega sem número, e a regra que este evento acorda lê
  // a ficha para decidir. Emitir antes de gravar entregaria a ela um contato
  // ainda vazio — exatamente o defeito mudo que esta correção conserta. E o
  // evento NÃO leva `caused_by_rule`: o fato é do mundo, não uma regra falando
  // consigo mesma, e o anti-laço do motor (`lib/automation/engine.ts`) segue
  // valendo para os eventos que uma AÇÃO do motor emite.
  await emitirTelefoneAdicionado({
    organizationId: p.organizationId,
    contactId: p.contactId,
    telefone: p.telefone,
  });

  return true;
}

/**
 * O e-mail está no texto que o cliente escreveu neste turno? Qualquer falha na
 * leitura responde NÃO: o desfecho vira proposta, que é onde a pessoa decide.
 */
async function emailEstaNaMensagemDoTurno(
  email: string,
  lerMensagem: () => Promise<string | null>,
): Promise<boolean> {
  try {
    const texto = await lerMensagem();
    return typeof texto === "string" && emailApareceNaMensagem(email, texto);
  } catch (err) {
    logger.warn("[email-de-ficha-vazia] leitura da mensagem do turno falhou", {
      erro: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * A ESCRITA do e-mail de ficha vazia — a mesma forma de
 * `gravarTelefoneDeFichaVazia`, e a mesma TRAVA: um UPDATE só, com
 * `email is null` DENTRO dele. Não é "ler e depois decidir": é o banco
 * recusando a escrita se a ficha ganhou e-mail nesse meio tempo — ou se o
 * contato foi anonimizado, bloqueado ou fundido em outro.
 *
 * `consent` entra no MESMO ato, em merge por finalidade, com a mesma base legal
 * do telefone (L-05 transactional).
 *
 * ⚠️ SEM EVENTO, e é de propósito: o telefone emite `contact.phone_added`
 * porque o PATCH da ficha emite; para o e-mail o PATCH não tem evento de
 * transição (`app/api/v1/contacts/_handler.ts`), então este caminho também não
 * inventa um.
 *
 * @returns `true` só quando UMA linha foi gravada.
 */
async function gravarEmailDeFichaVazia(
  db: SupabaseClient,
  p: {
    organizationId: string;
    contactId: string;
    email: string;
    consentAtual: Record<string, unknown> | null;
  },
): Promise<boolean> {
  const { data, error } = await db
    .from("contacts")
    .update({
      email: p.email,
      consent: {
        ...(p.consentAtual ?? {}),
        transactional: {
          granted: true,
          granted_at: new Date().toISOString(),
          source: "informado pelo titular em atendimento; aplicado automaticamente sem decisão humana",
        },
      },
    })
    .eq("organization_id", p.organizationId)
    .eq("id", p.contactId)
    .is("email", null)
    // As mesmas guardas de contato do telefone e do nome, DENTRO do UPDATE.
    .eq("is_anonymized", false)
    .eq("is_blocked", false)
    .is("is_merged_into", null)
    .select("id");

  // 23505 (e-mail de outro contato), erro de banco e corrida perdida (0 linhas):
  // nada aconteceu, nada é anunciado.
  if (error) return false;
  return Array.isArray(data) && data.length === 1;
}

/**
 * #3283 — o `contact.phone_added` do caminho da captura automática.
 *
 * `emit_event` RESERVA este tipo ao servidor (0670: `auth.uid()` não nulo →
 * `reserved_message_received`, 42501), e o client que grava a ficha pode ser o
 * de sessão: a emissão sai pelo client de serviço, como no PATCH da ficha
 * (`createAdminClient`).
 *
 * ⚠️ A falha aqui NÃO desfaz a gravação. O número já está na ficha quando esta
 * função roda, e o `true` devolvido é o que decide o desfecho de quem chama:
 * devolvê-lo `false` por causa do evento faria o número virar PROPOSTA depois
 * de ter sido gravado. O erro não some — vai para o log com organização e
 * contato, como o PATCH registra o dele.
 */
async function emitirTelefoneAdicionado(p: {
  organizationId: string;
  contactId: string;
  telefone: string;
}): Promise<void> {
  await createAdminClient()
    .rpc("emit_event", {
      p_event_type: "contact.phone_added",
      p_entity_kind: "contact",
      p_entity_id: p.contactId,
      // O MESMO payload do PATCH da ficha: o número em E.164, e nada além dele.
      p_payload: { phone_number: p.telefone },
      // O ATOR: a captura automática — não uma pessoa, não uma regra, e não o
      // agente que falou com o cliente (a escrita não foi decisão dele).
      p_metadata: { actor_kind: "system", source: "telefone-de-ficha-vazia" },
      p_organization_id: p.organizationId,
    })
    .then(({ error }) => {
      if (error) {
        logger.warn("[telefone-de-ficha-vazia] emit_event contact.phone_added falhou", {
          organization_id: p.organizationId,
          contact_id: p.contactId,
          error: error.message,
        });
      }
    });
}

// ---------------------------------------------------------------------------
// O VENCIMENTO
// ---------------------------------------------------------------------------

export interface ResultadoDoVencimento {
  vencidas: number;
  itensDeCaixa: number;
}

/**
 * Fecha as propostas que ninguém decidiu.
 *
 * **Vencer É uma decisão** — a do relógio, na ausência da humana. Sem isto, a
 * pendência fica na ficha para sempre: um badge permanente que simula atenção e
 * adia a decisão em vez de cobrá-la. Foi por isso que `expires_at` nasceu
 * obrigatório na 0123, e uma coluna de prazo que ninguém cobre é pior que
 * nenhuma — promete um limite que não existe.
 *
 * ⚠️ Devolve o número de vencidas, não `void`: quem chama precisa poder dizer
 * "rodei e não havia nada" em vez de "rodei". As duas frases têm a mesma cara
 * num log que só registra sucesso.
 */
export async function vencePropostasDeDado(
  db: ReturnType<typeof createAdminClient>,
  organizationId: string,
  agora: Date,
): Promise<ResultadoDoVencimento> {
  const r: ResultadoDoVencimento = { vencidas: 0, itensDeCaixa: 0 };

  const { data, error } = await db
    .from("contact_field_proposals")
    .select("id, contact_id, campo")
    .eq("organization_id", organizationId)
    .eq("status", "pending")
    .lt("expires_at", agora.toISOString());
  if (error) throw new Error(`vencimento de proposta de dado: ${error.message}`);

  const vencidas = (data ?? []) as Array<{ id: string; contact_id: string; campo: string }>;
  if (vencidas.length === 0) return r;

  for (const p of vencidas) {
    const { error: upErr } = await db
      .from("contact_field_proposals")
      .update({ status: "expired", decided_at: agora.toISOString() })
      .eq("id", p.id)
      .eq("organization_id", organizationId)
      // Não atropela quem decidiu no MESMO instante: o `pending` no WHERE é a
      // mesma trava que a rota de decisão usa, do outro lado da corrida.
      .eq("status", "pending");
    if (upErr) continue;
    r.vencidas += 1;
  }

  if (r.vencidas > 0) {
    // UM item para o lote, não um por proposta: cinquenta avisos idênticos são
    // o mesmo ruído que a fila existe para evitar. E reusa o item aberto se já
    // houver — item que se duplica a cada tick é a praga que ele evitaria.
    const { data: jaAberto } = await db
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("kind", "contact_proposal_expired")
      .eq("status", "open")
      .maybeSingle();

    if (!jaAberto) {
      const n = r.vencidas;
      // A Central mostra o texto como foi gravado: o aviso nasce no idioma da organização.
      const idioma = await idiomaDoAviso(db, organizationId);
      const { data: item } = await db
        .from("agent_inbox_items")
        .insert({
          organization_id: organizationId,
          kind: "contact_proposal_expired",
          severity: "info",
          title:
            n === 1
              ? traduzir("Uma informação de cliente venceu sem alguém conferir", idioma)
              : preencher(traduzir("{n} informações de clientes venceram sem alguém conferir", idioma), { n }),
          // Diz o que ACONTECEU e o que fazer. Não repete o valor: o aviso é
          // lido por quem talvez não devesse ver o dado, e o dado continua na
          // ficha de quem tem acesso a ela.
          body:
            n === 1
              ? traduzir(
                  "O assistente ouviu um dado na conversa com um cliente e ninguém confirmou a tempo. Ele saiu da ficha para não parecer que já estava salvo. Se a informação ainda importa, peça de novo ou preencha à mão.",
                  idioma,
                )
              : traduzir(
                  "O assistente ouviu alguns dados na conversa com clientes e ninguém confirmou a tempo. Eles saíram da ficha para não parecer que já estava salvo. Se a informação ainda importa, peça de novo ou preencha à mão.",
                  idioma,
                ),
          ref_kind: "organization",
          ref_id: organizationId,
        })
        .select("id")
        .maybeSingle();
      if (item) r.itensDeCaixa = 1;
    }
  }

  return r;
}
