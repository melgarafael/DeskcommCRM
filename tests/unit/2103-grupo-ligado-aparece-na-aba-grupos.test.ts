/**
 * #2103 — o grupo LIGADO aparece na aba Grupos do inbox, e só na organização
 * dele.
 *
 * ─── O que este arquivo mede, e por que ele existe ──────────────────────────
 *
 * A cadeia da aba Grupos já está presa em dois lugares: o clique manda
 * `is_group=true` (`inbox-filtro-de-grupos.test.tsx`) e o handler vira
 * `.eq("is_group", true)` (`filtro-de-grupos-da-inbox-e-aplicado.test.ts`). O
 * que faltava era o DADO: ligar um grupo gravava a linha em
 * `channel_session_groups` e nada mais — a conversa só nascia na primeira
 * mensagem (`gravarMensagemDeGrupo`). Num grupo silencioso (ou cujo acervo o
 * canal não devolveu), a aba Grupos ficava vazia para sempre, mesmo com o
 * grupo LIGADO — que é exatamente o relato da issue.
 *
 * Aqui o "liga grupo" roda de verdade (`alternarGrupo`) e o resultado entra no
 * handler de listagem de verdade (`listConversationsHandler`):
 *
 *   1. a aba Grupos da org do grupo devolve a conversa;
 *   2. a aba Grupos de OUTRA organização não devolve (isolamento);
 *   3. a aba de conversas INDIVIDUAIS devolve exatamente o mesmo de antes;
 *   4. ligar o mesmo grupo duas vezes (entrega repetida do mesmo payload)
 *      deixa UMA conversa e UM contato.
 */
import { describe, expect, it, vi } from "vitest";

import { listConversationsHandler } from "@/app/api/v1/conversations/_handler";
import { alternarGrupo, type DepsDeGrupos } from "@/lib/grupos/servico";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { listConversationsQuerySchema } from "@/lib/schemas";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const SESSAO_A = "aaaaaaaa-1111-4111-8111-111111111111";
const GRUPO = "120363000000000210@g.us";
const INDIVIDUAL_A = { id: "pessoa-a", organization_id: ORG_A, is_group: false, group_chat_id: null, contact_id: "ct-pessoa", contato_pessoal: false, contato_dono_pessoal: null, status: "open", assigned_to_user_id: null, comando_da_conversa: "aguardando", last_message_at: "2026-10-02T00:00:00Z", awaiting_since: "2026-10-02T00:00:00Z" };

interface LinhaConversa extends Record<string, unknown> {
  id: string;
}

/** Banco em memória com o MESMO recorte que o PostgREST aplica. */
function bancoDeLista(rows: LinhaConversa[]) {
  function cadeiaPara(dadosIniciais: LinhaConversa[]) {
    let dados = dadosIniciais;
    const cadeia: Record<string, unknown> = {
      select: () => cadeia,
      order: () => cadeia,
      limit: () => cadeia,
      eq: (col: string, val: unknown) => {
        dados = dados.filter((r) => r[col] === val);
        return cadeia;
      },
      in: (col: string, vals: unknown[]) => {
        dados = dados.filter((r) => vals.includes(r[col]));
        return cadeia;
      },
      is: (col: string, val: unknown) => {
        dados = dados.filter((r) => (val === null ? r[col] === null : r[col] === val));
        return cadeia;
      },
      gt: (col: string, val: unknown) => {
        dados = dados.filter((r) => (r[col] as number) > (val as number));
        return cadeia;
      },
      not: () => cadeia,
      or: () => cadeia,
      ilike: () => cadeia,
      then: (ok: (v: { data: unknown; error: null }) => unknown, no?: (e: unknown) => unknown) =>
        Promise.resolve({ data: dados, error: null }).then(ok, no),
    };
    return { cadeia, linhas: () => dados };
  }
  const principal = cadeiaPara(rows);
  const supabase = {
    from: (tabela: string) => (tabela === "conversations" ? principal.cadeia : cadeiaPara([]).cadeia),
  } as never;
  return { supabase };
}

function ctx(org: string): HandlerCtx {
  return { organization_id: org, actor: { type: "user", id: "55555555-5555-4555-8555-555555555555" }, requestId: "req-2103" };
}

function consulta(params: Record<string, string>) {
  return listConversationsQuerySchema.parse({ ...params, limit: "50" });
}

async function abaGrupos(linhas: LinhaConversa[], org: string) {
  const r = await listConversationsHandler(bancoDeLista(linhas).supabase, ctx(org), consulta({ is_group: "true" }));
  return r.conversations.map((c) => c.id).sort();
}
async function abaIndividuais(linhas: LinhaConversa[], org: string) {
  const r = await listConversationsHandler(bancoDeLista(linhas).supabase, ctx(org), consulta({ is_group: "false" }));
  return r.conversations.map((c) => c.id).sort();
}

/**
 * O caminho real de "ligar grupo", com o banco de mentira. `garantirConversa`
 * é a dependência NOVA (#2103): é ela que materializa contato + conversa do
 * grupo no ato de ligar. O dublê guarda o que ela cria para a listagem ler.
 */
function ligar(linhas: LinhaConversa[], opts: { falhaMaterializacao?: boolean } = {}) {
  const gravadas = new Map<string, { group_chat_id: string; enabled: boolean; subject: string | null }>();
  const contatos = new Set<string>();
  const d = {
    db: {
      lerSessao: vi.fn(async () => ({
        provider: "waha" as const,
        sessionRef: "s1",
        groupsCapability: "full" as const,
        metadata: {},
      })),
      listarLinhas: vi.fn(async () => []),
      contarLigados: vi.fn(async () => [...gravadas.values()].filter((l) => l.enabled).length),
      gravarLinha: vi.fn(async (_org: string, _sess: string, row: { group_chat_id: string; enabled: boolean; subject: string | null }) => {
        gravadas.set(row.group_chat_id, row);
        return { id: `linha-${row.group_chat_id}` };
      }),
      definirIa: vi.fn(async () => null),
      registrarLeituraLiberada: vi.fn(async () => true),
      limparLeituraLiberada: vi.fn(async () => true),
      registrarLigarGruposNovos: vi.fn(async () => true),
    },
    listGroups: vi.fn(async () => [{ chatId: GRUPO, subject: "Grupo do relato" }]),
    setGroupIntake: vi.fn(async () => true),
    garantirConversaDoGrupo: vi.fn(async (e: { organizationId: string; channelSessionId: string; groupChatId: string }) => {
      if (opts.falhaMaterializacao) throw new Error("banco fora");
      // Mesma régua do banco: `uq_contacts_grupo` e o unique de `conversations`
      // fazem a segunda chamada cair no MESMO contato e na MESMA conversa.
      const chave = `${e.organizationId}:${e.groupChatId}`;
      const idConversa = `conversa-${e.groupChatId}`;
      const idContato = `contato-${e.groupChatId}`;
      if (contatos.has(chave)) {
        expect(linhas.filter((l) => l.id === idConversa)).toHaveLength(1);
        return { contactId: idContato, conversationId: idConversa };
      }
      contatos.add(chave);
      linhas.push({
        id: idConversa,
        organization_id: e.organizationId,
        is_group: true,
        group_chat_id: e.groupChatId,
        contact_id: idContato,
        contato_pessoal: false,
        contato_dono_pessoal: null,
        status: "open",
        assigned_to_user_id: null,
        comando_da_conversa: "aguardando",
        last_message_at: null,
        awaiting_since: null,
      });
      return { contactId: idContato, conversationId: idConversa };
    }),
    audit: vi.fn(async () => {}),
    agora: () => new Date("2026-12-13T12:00:00.000Z"),
  } as unknown as DepsDeGrupos;
  return d;
}

const entrada = { organizationId: ORG_A, channelSessionId: SESSAO_A, subject: "Grupo do relato", actorUserId: "u1", requestId: "r1" };

describe("#2103 — grupo ligado na aba Grupos", () => {
  it("ligar o grupo põe a conversa dele na aba Grupos da organização dele", async () => {
    const linhas: LinhaConversa[] = [];
    await alternarGrupo(ligar(linhas), { ...entrada, groupChatId: GRUPO, ligar: true });

    expect(linhas.map((l) => [l.id, l.organization_id, l.is_group, l.group_chat_id])).toEqual([
      [`conversa-${GRUPO}`, ORG_A, true, GRUPO],
    ]);
    await expect(abaGrupos(linhas, ORG_A)).resolves.toEqual([`conversa-${GRUPO}`]);
  });

  it("a mesma conversa NÃO aparece na aba Grupos de outra organização", async () => {
    const linhas: LinhaConversa[] = [INDIVIDUAL_A];
    await alternarGrupo(ligar(linhas), { ...entrada, groupChatId: GRUPO, ligar: true });

    await expect(abaGrupos(linhas, ORG_B)).resolves.toEqual([]);
    // Controle: a conversa existe mesmo (a da org A aparece).
    await expect(abaGrupos(linhas, ORG_A)).resolves.toEqual([`conversa-${GRUPO}`]);
  });

  it("a aba de conversas INDIVIDUAIS devolve exatamente o que devolvia antes", async () => {
    const linhas: LinhaConversa[] = [{ ...INDIVIDUAL_A }];
    const antes = await abaIndividuais(linhas, ORG_A);

    await alternarGrupo(ligar(linhas), { ...entrada, groupChatId: GRUPO, ligar: true });

    await expect(abaIndividuais(linhas, ORG_A)).resolves.toEqual(antes);
    expect(antes).toEqual(["pessoa-a"]);
  });

  it("entrega repetida do MESMO grupo (ligar duas vezes) deixa UMA conversa", async () => {
    const linhas: LinhaConversa[] = [];
    const deps = ligar(linhas);
    await alternarGrupo(deps, { ...entrada, groupChatId: GRUPO, ligar: true });
    await alternarGrupo(deps, { ...entrada, groupChatId: GRUPO, ligar: true });

    expect(linhas.filter((l) => l.group_chat_id === GRUPO)).toHaveLength(1);
    await expect(abaGrupos(linhas, ORG_A)).resolves.toEqual([`conversa-${GRUPO}`]);
  });

  it("falha ao materializar a conversa NÃO derruba o ato de ligar o grupo", async () => {
    const linhas: LinhaConversa[] = [];
    await expect(
      alternarGrupo(ligar(linhas, { falhaMaterializacao: true }), { ...entrada, groupChatId: GRUPO, ligar: true }),
    ).resolves.toEqual({ enabled: true });
    // O grupo continua ligado no WhatsApp/CRM: a conversa é o efeito secundário.
    await expect(abaGrupos(linhas, ORG_A)).resolves.toEqual([]);
  });

  it("DESLIGAR não cria conversa (só ligar materializa)", async () => {
    const linhas: LinhaConversa[] = [];
    const deps = ligar(linhas);
    await alternarGrupo(deps, { ...entrada, groupChatId: GRUPO, ligar: false });
    expect(deps.garantirConversaDoGrupo).not.toHaveBeenCalled();
    await expect(abaGrupos(linhas, ORG_A)).resolves.toEqual([]);
  });
});
