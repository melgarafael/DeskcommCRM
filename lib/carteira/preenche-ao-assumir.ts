/**
 * ASSUMIR UMA CONVERSA DÁ CARTEIRA AO CLIENTE QUE NÃO TINHA — e só a ele.
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * Há DOIS donos no CRM: o responsável pela conversa (e pelo negócio) e a
 * carteira do contato (`contacts.carteira_user_id`). O botão Assumir grava o
 * primeiro e, quando o contato tem um negócio aberto sem dono, o negócio
 * (`fn_conversation_assign`, #4019). A carteira ficava de fora: o atendente
 * assumia, passava a ser o responsável, e o cliente continuava SEM dono — sem
 * aparecer em "minha carteira", sem receber aviso de "cliente da sua carteira
 * falou" e sem um humano de referência para as automações de passagem.
 *
 * ─── A regra ────────────────────────────────────────────────────────────────
 *
 * Com a opção da empresa LIGADA, quem assume a conversa de um cliente que NÃO
 * tem carteira passa a ser o dono dele. Só isso. Quem já tem dono — o próprio atendente ou um colega — não é
 * tocado: a carteira de um colega é decisão do gerente (doc 250, 1-B), e esta
 * função nunca "rouba" cliente. Contato pessoal (não é cliente) e contato
 * mesclado em outro também ficam de fora.
 *
 * ─── Por que não é um caminho novo de dono ──────────────────────────────────
 *
 * A escrita é a MESMA porta única da tela da carteira
 * (`fn_definir_carteira_do_cliente`, origem `manual`, ator = quem assumiu). A
 * função do banco repete a régua de posse: o atendente (`agent`) pode dar
 * carteira ao cliente SEM dono cuja conversa está com ele, e a conversa acabou
 * de ficar com ele. Nada aqui afrouxa permissão, e quem não passar na régua do
 * banco recebe a recusa dela — que esta função engole com log.
 *
 * ─── A falha NUNCA vira falha de assumir ────────────────────────────────────
 *
 * Quando isto roda, a conversa JÁ é de quem clicou (ou de quem respondeu, no
 * "assumir ao responder"). Falhar aqui devolveria erro a um claim que
 * funcionou, e o operador tentaria de novo. A carteira é o efeito secundário:
 * se não deu, fica o log e o cliente segue sem dono, como era antes.
 */
import { audit } from "@/lib/audit";
import { assumirPreencheCarteira } from "@/lib/schemas/routing";
import { createAdminClient } from "@/lib/supabase/admin";

export interface PreencherCarteiraAoAssumirParams {
  organizationId: string;
  /** O contato da conversa assumida; `null` = conversa sem contato (nada a fazer). */
  contactId: string | null | undefined;
  /** Quem assumiu — e quem passa a ser o dono, se o cliente não tinha. */
  atorId: string;
  requestId: string;
}

interface LinhaDoContato {
  carteira_user_id: string | null;
  is_personal: boolean | null;
  is_merged_into: string | null;
}

/**
 * Dá a carteira de um cliente SEM dono a quem acabou de assumir a conversa dele,
 * SÓ quando a empresa ligou `settings.routing.claim_fills_empty_carteira`
 * (desligado de fábrica: a carteira nasceu como escolha de quem gerencia).
 * Nunca lança: o claim já aconteceu.
 */
export async function preencherCarteiraVaziaAoAssumir(
  p: PreencherCarteiraAoAssumirParams,
): Promise<void> {
  if (!p.contactId) return;

  try {
    const admin = createAdminClient();

    const { data: org, error: erroDaEmpresa } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", p.organizationId)
      .maybeSingle();
    if (erroDaEmpresa) throw erroDaEmpresa;
    // Desligado (o padrão) ou ilegível: nada a fazer, como antes desta função.
    if (!assumirPreencheCarteira((org as { settings?: unknown } | null)?.settings)) return;

    const { data: contato, error: erroDeLeitura } = await admin
      .from("contacts")
      .select("carteira_user_id, is_personal, is_merged_into")
      .eq("organization_id", p.organizationId)
      .eq("id", p.contactId)
      .maybeSingle();
    if (erroDeLeitura) throw erroDeLeitura;

    const linha = contato as LinhaDoContato | null;
    if (!linha) return;
    // Já tem dono (qualquer um), é pessoal, ou foi mesclado em outra ficha:
    // não é "cliente sem dono".
    if (linha.carteira_user_id !== null) return;
    if (linha.is_personal === true) return;
    if (linha.is_merged_into !== null) return;

    const { error } = await admin.rpc("fn_definir_carteira_do_cliente", {
      p_org: p.organizationId,
      p_actor: p.atorId,
      p_contact: p.contactId,
      p_dono: p.atorId,
      p_origem: "manual",
    });
    if (error) throw error;

    await audit({
      action: "contact.carteira_changed",
      actorUserId: p.atorId,
      organizationId: p.organizationId,
      resourceType: "contact",
      resourceId: p.contactId,
      requestId: p.requestId,
      metadata: {
        antes: null,
        depois: p.atorId,
        origem: "manual",
        adotados: true,
        motivo: "assumiu_a_conversa",
      },
    });
  } catch (erro) {
    console.error("[carteira.assumir] carteira do cliente não preenchida", erro);
  }
}
