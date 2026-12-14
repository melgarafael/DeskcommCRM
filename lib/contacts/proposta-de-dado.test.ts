/**
 * O NASCIMENTO (issue #1546): a fila de proposta passa a aceitar `birthdate`.
 *
 * São DUAS as fronteiras que este arquivo confere, porque as duas já
 * divergiram no histórico do repo e a divergência é o defeito silencioso:
 *
 *  1. A do CÓDIGO — `CAMPOS_PROPONIVEIS` e `valorAceitavel`, que é o que o
 *     agente consegue pedir. Data de nascimento é o dado que a clínica da issue
 *     precisa para mandar parabenizar sem digitação manual.
 *  2. A do BANCO — o CHECK de `contact_field_proposals.campo`, lido da cadeia
 *     de migrations E do `baseline.sql` (o que o kit self-host aplica; os dois
 *     são o mesmo vocabulário visto de lados diferentes, e o repo já pagou por
 *     dividi-los: PR #963, medido em `check-do-baseline-nao-diverge-da-cadeia`).
 *
 * Aqui não se testa Postgres — `tests/invariants/proposta-de-dado-do-contato.test.ts`
 * roda a função contra um banco de verdade quando há Docker. O que se guarda
 * aqui é a propriedade estática que qualquer clone tem na árvore: o que o
 * código deixa a IA propor é exatamente o que o banco deixa entrar.
 *
 * O cliente fake de Supabase existe por outro motivo: as RECUSAS dependem de
 * estado (o contato existe? o valor já está gravado?), e sem um dublê elas só
 * seriam exercitáveis contra o banco — o que deixaria este arquivo mudo na
 * máquina de quem roda `pnpm test:unit` sem Docker, que é a maioria.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { CAMPOS_PROPONIVEIS, proporDadoDoContato, valorAceitavel } from "./proposta-de-dado";

/**
 * ⚠️ O CLIENT DE SERVIÇO É DUBLADO AQUI (#3283).
 *
 * O caminho da captura automática passou a EMITIR `contact.phone_added`
 * (`createAdminClient().rpc("emit_event", …)`) — e os casos abaixo exercitam,
 * justamente, o desfecho "gravou sozinho". Sem o dublê, um clone com `.env` de
 * verdade emitiria um evento REAL no Supabase de quem roda a suíte (`unit` não é
 * sandbox de produção), e no CI a chamada morreria no host-placeholder do setup,
 * deixando um aviso de `fetch failed` no log de um caso que é verde.
 */
const { rpcDoServico } = vi.hoisted(() => ({
  rpcDoServico: vi.fn(async (_fn: string, _args: unknown) => ({ data: null, error: null })),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc: rpcDoServico }),
}));

// --------------------------------------------------------------------------
// A fronteira do BANCO, lida da árvore
// --------------------------------------------------------------------------

const DIR_MIGRATIONS = join(process.cwd(), "supabase", "migrations");
const BASELINE = join(process.cwd(), "supabase", "baseline.sql");

/**
 * Os literais do ÚLTIMO `check` que nomeia a constraint num texto.
 *
 * Posição é a regra, não contagem: tanto a cadeia quanto o baseline podem
 * reconstruir a mesma constraint mais de uma vez, e quem fica de pé é o último
 * bloco — o mesmo critério de `check-do-baseline-nao-diverge-da-cadeia`.
 *
 * Só o bloco conta, não qualquer menção: o comentário que aponta para a
 * constraint é tão nomeado quanto o SQL e não traz literais nenhum. Por isso a
 * janela é ancorada no `check (` seguinte, e não na primeira ocorrência do nome.
 */
function vocabularioFinal(texto: string, constraint: string): string[] {
  const blocos = [
    ...texto.matchAll(
      new RegExp(`${constraint}\\s+check\\s*\\(([\\s\\S]{0,400}?)\\)\\s*;`, "gi"),
    ),
  ];
  const ultimo = blocos.at(-1)?.[1] ?? "";
  const literais = [...ultimo.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]!);
  return [...new Set(literais)];
}

const CONSTR = "contact_field_proposals_campo_check";

function textoDaCadeia(): string {
  const arquivos = readdirSync(DIR_MIGRATIONS)
    .filter((a) => a.endsWith(".sql"))
    .sort(); // prefixo é timestamp de largura fixa: ordem lexicográfica = ordem de aplicação
  return arquivos.map((a) => readFileSync(join(DIR_MIGRATIONS, a), "utf8")).join("\n");
}

describe("a lista do código e a do banco são a MESMA fronteira", () => {
  it("a cadeia de migrations aceita tudo que o código deixa propor", () => {
    const banco = vocabularioFinal(textoDaCadeia(), CONSTR);
    expect(banco, "o CHECK da cadeia não aceita o que o código propõe — a proposta morreria em 23514").toEqual(
      [...CAMPOS_PROPONIVEIS],
    );
  });

  it("o baseline (o que o kit self-host aplica) aceita tudo que o código deixa propor", () => {
    const banco = vocabularioFinal(readFileSync(BASELINE, "utf8"), CONSTR);
    expect(banco, "o baseline ficou para trás da cadeia: a VPS de quem instala recusaria o nascimento").toEqual(
      [...CAMPOS_PROPONIVEIS],
    );
  });
});

// --------------------------------------------------------------------------
// A fronteira do CÓDIGO
// --------------------------------------------------------------------------

describe("o nascimento é um dado proponível, e tem forma", () => {
  it("entra na lista fechada de campos", () => {
    expect(CAMPOS_PROPONIVEIS).toContain("birthdate");
  });

  it("aceita a MESMA forma que a coluna e o PATCH aceitam: AAAA-MM-DD", () => {
    expect(valorAceitavel("birthdate", "1990-09-14")).toBe(true);
    // Bissexto de verdade: 2024 teve 29 de fevereiro.
    expect(valorAceitavel("birthdate", "2024-02-29")).toBe(true);
  });

  it("recusa o que tem forma de data mas não É data — o cron não acionaria", () => {
    expect(valorAceitavel("birthdate", "1990-02-30")).toBe(false);
    expect(valorAceitavel("birthdate", "2023-02-29")).toBe(false);
    expect(valorAceitavel("birthdate", "1990-13-01")).toBe(false);
  });

  it("recusa a data no formato que a tela NÃO grava e o brasilinho comum", () => {
    expect(valorAceitavel("birthdate", "14/09/1990")).toBe(false);
    expect(valorAceitavel("birthdate", "14-09-1990")).toBe(false);
    expect(valorAceitavel("birthdate", "14 de setembro de 1990")).toBe(false);
  });

  it("recusa o nascimento que ainda vai acontecer", () => {
    expect(valorAceitavel("birthdate", "2999-01-01")).toBe(false);
  });
});

// --------------------------------------------------------------------------
// A proposta NASCE, com o nascimento
// --------------------------------------------------------------------------

type Linha = Record<string, unknown>;

/**
 * O mínimo que `proporDadoDoContato` encosta: le a linha do contato e insere a
 * proposta. Nada além disso é exercitado aqui — o resto (RLS, índice único,
 * anonimização de verdade) é do invariante, que tem banco.
 */
function dbFalso(contato: Linha | null) {
  const inseridas: Linha[] = [];
  const db = {
    from(tabela: string) {
      if (tabela === "contacts") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: contato, error: null }),
              }),
            }),
          }),
        };
      }
      return {
        insert: (linha: Linha) => {
          inseridas.push(linha);
          return {
            select: () => ({ single: async () => ({ data: { id: "proposta-1" }, error: null }) }),
          };
        },
      };
    },
  };
  return { db: db as unknown as SupabaseClient, inseridas };
}

const ORG = "9a0b7e00-0000-4000-8000-000000000001";
const CONTATO = "b1a0b7e0-0000-4000-8000-000000000002";
/** O negócio ABERTO da pessoa — onde a atividade do telefone é pendurada. */
const LEAD = "c2b0b7e0-0000-4000-8000-000000000003";
const PIPELINE = "d3b0b7e0-0000-4000-8000-000000000004";

describe("propor nascimento", () => {
  it("cria a linha na fila sem tocar no cadastro", async () => {
    const { db, inseridas } = dbFalso({
      id: CONTATO,
      is_anonymized: false,
      email: null,
      name: null,
      phone_number: null,
      birthdate: null,
    });

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "birthdate",
      valor: "1990-09-14",
      trecho: "nasci em 14 de setembro de 1990",
    });

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(inseridas).toHaveLength(1);
    expect(inseridas[0]).toMatchObject({
      campo: "birthdate",
      valor_proposto: "1990-09-14",
      valor_anterior: null,
      organization_id: ORG,
      contact_id: CONTATO,
    });
  });

  it("o valor IGUAL ao que já está gravado não vira proposta — nada a decidir", async () => {
    // Esta é a asserção que protege o `select`: sem `birthdate` na leitura do
    // contato, `valor_anterior` viraria null, a comparação não casaria e o
    // cliente repetindo a própria data encheria a fila de propostas que
    // confirmam o que já é verdade.
    const { db, inseridas } = dbFalso({
      id: CONTATO,
      is_anonymized: false,
      email: null,
      name: null,
      phone_number: null,
      birthdate: "1990-09-14",
    });

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "birthdate",
      valor: " 1990-09-14 ",
    });

    expect(r).toEqual({ criada: false, motivo: "valor_igual_ao_atual" });
    expect(inseridas).toHaveLength(0);
  });

  it("a forma errada é recusada ANTES de a linha existir", async () => {
    const { db, inseridas } = dbFalso({ id: CONTATO, is_anonymized: false, birthdate: null });

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "birthdate",
      valor: "14/09/1990",
    });

    expect(r).toEqual({ criada: false, motivo: "valor_invalido" });
    expect(inseridas).toHaveLength(0);
  });
});

// --------------------------------------------------------------------------
// #2593 — o telefone informado pelo cliente é aplicado SOZINHO
// --------------------------------------------------------------------------

/**
 * O dublê dos casos da issue: ficha VAZIA (grava), valor INVÁLIDO (não grava) e
 * ficha JÁ PREENCHIDA (não sobrescreve). Ele precisa enxergar as TRÊS escritas
 * possíveis — o UPDATE condicional do telefone, o INSERT da proposta e a
 * ATIVIDADE na linha do tempo — porque a prova desses casos é justamente qual
 * delas aconteceu (e, na ficha preenchida, que a primeira NÃO aconteceu).
 *
 * `opcao.settings` é o `organizations.settings` da organização: `undefined` é a
 * instalação que nunca abriu a tela — o caso do PADRÃO DESLIGADO, que é o que
 * mais importa aqui (#2593, item 1 do CR). `opcao.leads` é o negócio em que a
 * atividade é pendurada; sem ele não há linha possível (`lead_id` é NOT NULL).
 */
function dbDeTelefone(
  contato: Linha,
  opcao: {
    linhasAtualizadas?: number;
    erroNoUpdate?: { code?: string; message: string };
    settings?: unknown;
    /** A leitura de `organizations` falha: o interruptor tem de ler como DESLIGADO. */
    erroNoInterruptor?: { message: string };
    leads?: Linha[];
  } = {},
) {
  const inseridas: Linha[] = [];
  const atualizacoes: Array<{ patch: Linha; filtros: Record<string, unknown> }> = [];
  const atividades: Linha[] = [];

  const db = {
    from(tabela: string) {
      if (tabela === "contacts") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: contato, error: null }),
              }),
            }),
          }),
          update: (patch: Linha) => {
            const filtros: Record<string, unknown> = {};
            const cadeia = {
              eq: (coluna: string, valor: unknown) => {
                filtros[coluna] = valor;
                return cadeia;
              },
              is: (coluna: string, valor: unknown) => {
                filtros[`${coluna} IS`] = valor;
                return cadeia;
              },
              select: async () => {
                atualizacoes.push({ patch, filtros });
                if (opcao.erroNoUpdate) return { data: null, error: opcao.erroNoUpdate };
                // A trava é a do campo que o patch grava: `phone_number is null`
                // para o telefone, `email is null` para o e-mail.
                const colunaDaTrava = "email" in patch ? "email IS" : "phone_number IS";
                // As guardas de contato valem como no banco: a linha só casa se
                // o contato NÃO está anonimizado, bloqueado nem fundido. Guarda
                // que o código não mandar não filtra nada — e o caso que a
                // cobra reprova.
                const guardasCasam =
                  (filtros.is_anonymized === undefined ||
                    (contato.is_anonymized ?? false) === filtros.is_anonymized) &&
                  (filtros.is_blocked === undefined || (contato.is_blocked ?? false) === filtros.is_blocked) &&
                  (filtros["is_merged_into IS"] === undefined || (contato.is_merged_into ?? null) === null);
                const travou = filtros[colunaDaTrava] === null && guardasCasam;
                const linhas = travou ? (opcao.linhasAtualizadas ?? 1) : 0;
                return { data: linhas > 0 ? [{ id: contato.id }] : [], error: null };
              },
            };
            return cadeia;
          },
        };
      }
      // O INTERRUPTOR (#2593): `lerTelefoneDeFichaVazia` lê a organização.
      if (tabela === "organizations") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () =>
                opcao.erroNoInterruptor
                  ? { data: null, error: opcao.erroNoInterruptor }
                  : { data: { settings: opcao.settings ?? null }, error: null },
            }),
          }),
        };
      }
      // O ROTEAMENTO contato→negócio do rastro: um negócio ABERTO da pessoa e
      // o funil padrão da organização.
      if (tabela === "crm_leads") {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({
                data:
                  opcao.leads ??
                  [
                    {
                      id: LEAD,
                      organization_id: ORG,
                      pipeline_id: PIPELINE,
                      status: "open",
                      last_activity_at: null,
                      created_at: "2026-10-01T00:00:00.000Z",
                    },
                  ],
                error: null,
              }),
            }),
          }),
        };
      }
      if (tabela === "crm_pipelines") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({ data: { id: PIPELINE }, error: null }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (tabela === "crm_lead_activities") {
        return {
          insert: (linha: Linha) => {
            atividades.push(linha);
            return { error: null };
          },
        };
      }
      return {
        insert: (linha: Linha) => {
          inseridas.push(linha);
          return {
            select: () => ({ single: async () => ({ data: { id: "proposta-1" }, error: null }) }),
          };
        },
      };
    },
  };
  return { db: db as unknown as SupabaseClient, inseridas, atualizacoes, atividades };
}

const FICHA_VAZIA: Linha = {
  id: CONTATO,
  is_anonymized: false,
  email: null,
  name: null,
  phone_number: null,
  birthdate: null,
  // Uma finalidade que o patch NÃO pode apagar: o `consent` é merge por
  // finalidade, e gravar `transactional` cego mataria o marketing de quem já
  // tinha dado.
  consent: { marketing: { granted: true, granted_at: "2026-01-01T00:00:00.000Z" } },
};

/**
 * O `organizations.settings` de quem LIGOU a opção (#2593, item 1 do CR). É a
 * forma exata que a action grava — `crm` mesclado, sem apagar `cliente_pela_agenda`.
 */
const OPCAO_LIGADA = { crm: { cliente_pela_agenda: false, telefone_de_ficha_vazia: true } };
/** O jsonb de quem DESLIGOU depois de ter ligado. */
const OPCAO_DESLIGADA = { crm: { telefone_de_ficha_vazia: false } };

describe("#2593: o telefone informado pelo cliente", () => {
  it("caso 1 — ficha SEM telefone com a opção LIGADA: grava sozinho em E.164, sem nascer proposta", async () => {
    const { db, inseridas, atualizacoes, atividades } = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: OPCAO_LIGADA },
    );

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
      trecho: "meu número é (11) 99999-8888",
    });

    // O desfecho é ESCRITA, não fila — é o que a issue pede.
    expect(r).toEqual({ criada: false, motivo: "aplicado_automaticamente", telefone: "+5511999998888" });
    expect(inseridas, "nada entra na fila de propostas quando o telefone já foi gravado").toHaveLength(0);

    expect(atualizacoes).toHaveLength(1);
    const { patch, filtros } = atualizacoes[0]!;
    expect(patch.phone_number).toBe("+5511999998888");
    // A TRAVA: sem `phone_number IS null` no UPDATE, este código seria capaz de
    // sobrescrever um número que entrou entre a leitura e a escrita.
    expect(filtros).toMatchObject({ organization_id: ORG, id: CONTATO, "phone_number IS": null });
    // As guardas de contato vão no MESMO UPDATE (não só na leitura de antes).
    expect(filtros).toMatchObject({ is_anonymized: false, is_blocked: false, "is_merged_into IS": null });
    // A base legal gravada no mesmo ato, em merge — `marketing` sobrevive.
    expect(patch.consent).toMatchObject({
      marketing: { granted: true, granted_at: "2026-01-01T00:00:00.000Z" },
      transactional: {
        granted: true,
        granted_at: expect.any(String),
        source: expect.stringContaining("aplicado automaticamente"),
      },
    });
  });

  it("caso 1b — opção DESLIGADA (instalação nova, sem a chave): o telefone vira PROPOSTA, como hoje", async () => {
    // Este é o caso que o item 1 do CR existe para garantir: `settings` sem a
    // chave é TODA instalação que já existe — e ela não pode começar a gravar
    // sozinha porque o produto foi atualizado.
    const { db, inseridas, atualizacoes, atividades } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: {} });

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
      trecho: "meu número é (11) 99999-8888",
    });

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes, "desligada, o cadastro NÃO pode ser tocado").toHaveLength(0);
    expect(inseridas, "o dado ouvido segue PROPOSTO — é a regra da spec 17 §4b").toHaveLength(1);
    expect(inseridas[0]).toMatchObject({
      campo: "phone_number",
      valor_proposto: "+11999998888",
      organization_id: ORG,
      contact_id: CONTATO,
    });
    expect(atividades, "proposta não gera rastro de gravação automática").toHaveLength(0);
  });

  it("caso 1c — opção DESLIGADA de forma explícita: continua propondo", async () => {
    // A régua é "só o booleano `true` liga": `false` explícito é o caso de quem
    // LIGOU um dia e desligou depois — e o comportamento tem de voltar a ser o
    // de sempre.
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: OPCAO_DESLIGADA },
    );

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
    });

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(1);
  });

  it("o RASTRO na linha do tempo: com a opção ligada, a atividade do número aplicado nasce", async () => {
    // O item 2 do CR: a timeline do contato lê SÓ `crm_lead_activities`
    // (`app/api/v1/contacts/[id]/timeline/route.ts`), e a auditoria não aparece
    // para quem opera. Sem esta linha, o número entra na ficha sem nada na tela
    // dizendo de onde veio.
    const { db, atividades } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: OPCAO_LIGADA });

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
      trecho: "meu número é (11) 99999-8888",
    });

    // `toEqual` no objeto INTEIRO: o desfecho é ESCRITA, e o número
    // devolvido é o E.164 — quem chama a ferramenta responde ao cliente
    // com ESTE valor, não com o texto cru que ele digitou.
    expect(r).toEqual({
      criada: false,
      motivo: "aplicado_automaticamente",
      telefone: "+5511999998888",
    });
    expect(atividades, "a gravação automática precisa deixar rastro na timeline").toHaveLength(1);
    const a = atividades[0]!;
    // O tipo é o rótulo que a tela renderiza (`ACTIVITY_LABELS`), e o contato é
    // o do turno — é por `contact_id` que a timeline do contato encontra a linha.
    expect(a.type).toBe("contact_field_auto_applied");
    expect(a.contact_id).toBe(CONTATO);
    expect(a.lead_id).toBe(LEAD);
    expect(a.organization_id).toBe(ORG);
    // O NÚMERO legível para quem opera: é o que a issue pede que apareça.
    expect(String(a.reason)).toContain("+5511999998888");
    expect(a.payload).toMatchObject({ campo: "phone_number", telefone: "+5511999998888" });
    // O TRECHO que o cliente escreveu mora AQUI, e não na auditoria: esta
    // linha a anonimização limpa; a auditoria ela não alcança.
    expect(a.payload).toMatchObject({ trecho: "meu número é (11) 99999-8888" });
  });

  it("sem negócio aberto não há linha possível — e a ausência não derruba a gravação", async () => {
    // `crm_lead_activities.lead_id` é NOT NULL: contato sem negócio tem só
    // auditoria, limitação declarada do barramento. O que NÃO pode acontecer é a
    // falta do rastro desfazer a escrita que ele descreve.
    const { db, atualizacoes, atividades } = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: OPCAO_LIGADA, leads: [] },
    );

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
    });

    expect(r).toEqual({ criada: false, motivo: "aplicado_automaticamente", telefone: "+5511999998888" });
    expect(atualizacoes, "a ficha foi gravada mesmo sem negócio para pendurar o rastro").toHaveLength(1);
    expect(atividades).toHaveLength(0);
  });

  it("caso 2 — valor que não vira E.164: nada é gravado no cadastro", async () => {
    // Curto demais: recusado pela régua da própria proposta, nem chega à escrita.
    const curto = dbDeTelefone({ ...FICHA_VAZIA }, { settings: OPCAO_LIGADA });
    const r1 = await proporDadoDoContato(curto.db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "123",
    });
    expect(r1).toEqual({ criada: false, motivo: "valor_invalido" });
    expect(curto.atualizacoes, "valor inválido não pode encostar em contacts").toHaveLength(0);
    expect(curto.inseridas).toHaveLength(0);

    // 8 dígitos passam na régua LARGA da proposta (`valorAceitavel`), mas sem
    // DDI não viram E.164 — a regra da casa só dá `+55` para 10/11 dígitos.
    // Este é o caso em que a validação de E.164 é quem segura a escrita.
    const semDdi = dbDeTelefone({ ...FICHA_VAZIA }, { settings: OPCAO_LIGADA });
    const r2 = await proporDadoDoContato(semDdi.db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "12345678",
    });
    expect(r2.criada, JSON.stringify(r2)).toBe(true);
    expect(semDdi.atualizacoes, "sem DDI não há gravação automática").toHaveLength(0);
    expect(semDdi.inseridas).toHaveLength(1);
  });

  it("caso 3 — ficha JÁ COM telefone: o número existente não é sobrescrito", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      {
        ...FICHA_VAZIA,
        phone_number: "+551133334444",
      },
      { settings: OPCAO_LIGADA },
    );

    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
      trecho: "agora é outro número",
    });

    // Trocar telefone continua sendo decisão humana: nasce proposta, com o
    // `valor_anterior` de quem decidiu ver os dois lados.
    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes, "nenhum UPDATE sai daqui — sobrescrever é o defeito").toHaveLength(0);
    expect(inseridas).toHaveLength(1);
    expect(inseridas[0]).toMatchObject({
      campo: "phone_number",
      valor_anterior: "+551133334444",
      organization_id: ORG,
      contact_id: CONTATO,
    });
  });

  it("o UPDATE que não casa linha vira PROPOSTA — a informação não se perde e nada é sobrescrito", async () => {
    // Corrida: alguém preencheu o número entre a leitura e a escrita (0 linhas
    // casadas). A trava do `is("phone_number", null)` fez o banco recusar…
    const corrida = dbDeTelefone({ ...FICHA_VAZIA }, { settings: OPCAO_LIGADA, linhasAtualizadas: 0 });
    const r1 = await proporDadoDoContato(corrida.db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
    });
    expect(r1.criada, JSON.stringify(r1)).toBe(true);
    expect(corrida.inseridas, "sem linha gravada, o número continua como proposta").toHaveLength(1);

    // …e o mesmo para telefone que já é de OUTRO contato vivo desta
    // organização (índice parcial `uniq_contacts_org_phone` → 23505): a
    // deduplicação é da casa, e resolver isso é decisão humana (merge), não
    // uma escrita automática em cima de dois cadastros.
    const duplicado = dbDeTelefone(
      { ...FICHA_VAZIA },
      {
        settings: OPCAO_LIGADA,
        erroNoUpdate: { code: "23505", message: "duplicate key value violates unique constraint" },
      },
    );
    const r2 = await proporDadoDoContato(duplicado.db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
    });
    expect(r2.criada, JSON.stringify(r2)).toBe(true);
    expect(duplicado.inseridas).toHaveLength(1);
  });
});

// --------------------------------------------------------------------------
// O e-mail informado pelo cliente é aplicado SOZINHO — o espelho do telefone
// --------------------------------------------------------------------------

/** O `organizations.settings` de quem LIGOU a opção do e-mail. */
const EMAIL_LIGADO = { crm: { cliente_pela_agenda: false, email_de_ficha_vazia: true } };

describe("o e-mail informado pelo cliente (ficha vazia)", () => {
  /**
   * `mensagem` é o texto da mensagem de entrada do turno, como a ferramenta o
   * entrega (relido no banco com a prova de origem do runtime). Por padrão o
   * cliente ESCREVEU o e-mail; `undefined` explícito em `opcoes.mensagem` não
   * existe — quem quer "sem turno" usa `semTurno`.
   */
  const proporEmail = (
    db: SupabaseClient,
    valor = "  Ana.Souza@Exemplo.COM ",
    trecho?: string,
    opcoes: { mensagem?: string | null; semTurno?: boolean; leitor?: () => Promise<string | null> } = {},
  ) =>
    proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "email",
      valor,
      ...(trecho ? { trecho } : {}),
      ...(opcoes.semTurno
        ? {}
        : {
            mensagemDoTurno:
              opcoes.leitor ??
              (async () => ("mensagem" in opcoes ? (opcoes.mensagem ?? null) : `Pode mandar em ${valor.trim()}.`)),
          }),
    });

  it("opção DESLIGADA (instalação sem a chave): o e-mail vira PROPOSTA, como sempre", async () => {
    const { db, inseridas, atualizacoes, atividades } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: {} });

    const r = await proporEmail(db);

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes, "desligada, o cadastro NÃO pode ser tocado").toHaveLength(0);
    expect(inseridas).toHaveLength(1);
    expect(inseridas[0]).toMatchObject({
      campo: "email",
      valor_proposto: "ana.souza@exemplo.com",
      valor_anterior: null,
      organization_id: ORG,
      contact_id: CONTATO,
    });
    expect(atividades, "proposta não gera rastro de gravação automática").toHaveLength(0);
  });

  it("as duas opções são INDEPENDENTES: ligar o telefone não liga o e-mail, e `false` explícito desliga", async () => {
    for (const settings of [OPCAO_LIGADA, { crm: { email_de_ficha_vazia: false } }, { crm: { email_de_ficha_vazia: "true" } }]) {
      const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings });
      const r = await proporEmail(db);
      expect(r.criada, JSON.stringify(r)).toBe(true);
      expect(atualizacoes).toHaveLength(0);
      expect(inseridas).toHaveLength(1);
    }
    // E o inverso: a opção do e-mail não liga a escrita do telefone.
    const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
    const r = await proporDadoDoContato(db, {
      organizationId: ORG,
      contactId: CONTATO,
      campo: "phone_number",
      valor: "(11) 99999-8888",
    });
    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(1);
  });

  it("opção LIGADA + ficha SEM e-mail: grava sozinho, normalizado, sem nascer proposta", async () => {
    rpcDoServico.mockClear();
    const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });

    const r = await proporEmail(db, "  Ana.Souza@Exemplo.COM ", "meu e-mail é Ana.Souza@Exemplo.COM");

    // O desfecho é ESCRITA, e o valor devolvido é o que foi gravado.
    expect(r).toEqual({ criada: false, motivo: "aplicado_automaticamente", email: "ana.souza@exemplo.com" });
    expect(inseridas, "nada entra na fila de propostas quando o e-mail já foi gravado").toHaveLength(0);

    expect(atualizacoes).toHaveLength(1);
    const { patch, filtros } = atualizacoes[0]!;
    expect(patch.email).toBe("ana.souza@exemplo.com");
    expect(patch, "só o e-mail e a base legal entram no patch").not.toHaveProperty("phone_number");
    // A TRAVA: sem `email IS null` no UPDATE, este código seria capaz de
    // sobrescrever um e-mail que entrou entre a leitura e a escrita.
    expect(filtros).toMatchObject({ organization_id: ORG, id: CONTATO, "email IS": null });
    // As guardas de contato vão no MESMO UPDATE (não só na leitura de antes).
    expect(filtros).toMatchObject({ is_anonymized: false, is_blocked: false, "is_merged_into IS": null });
    // A base legal gravada no mesmo ato, em merge — `marketing` sobrevive.
    expect(patch.consent).toMatchObject({
      marketing: { granted: true, granted_at: "2026-01-01T00:00:00.000Z" },
      transactional: {
        granted: true,
        granted_at: expect.any(String),
        source: expect.stringContaining("aplicado automaticamente"),
      },
    });
    // Sem evento: o PATCH da ficha não emite nenhum ao ganhar e-mail, e este
    // caminho não inventa um.
    expect(rpcDoServico).not.toHaveBeenCalled();
  });

  it("o RASTRO na linha do tempo: a atividade do e-mail aplicado nasce, com o trecho", async () => {
    const { db, atividades } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });

    await proporEmail(db, "ana@exemplo.com", "pode mandar em ana@exemplo.com");

    expect(atividades, "a gravação automática precisa deixar rastro na timeline").toHaveLength(1);
    const a = atividades[0]!;
    // Tipo PRÓPRIO: o título da linha e o relatório saem do tipo.
    expect(a.type).toBe("contact_email_auto_applied");
    expect(a.contact_id).toBe(CONTATO);
    expect(a.lead_id).toBe(LEAD);
    expect(a.organization_id).toBe(ORG);
    expect(String(a.reason)).toContain("ana@exemplo.com");
    expect(a.payload).toMatchObject({
      campo: "email",
      email: "ana@exemplo.com",
      automatico: true,
      trecho: "pode mandar em ana@exemplo.com",
    });
  });

  it("sem negócio aberto não há linha possível — e a ausência não derruba a gravação", async () => {
    const { db, atualizacoes, atividades } = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: EMAIL_LIGADO, leads: [] },
    );

    const r = await proporEmail(db, "ana@exemplo.com");

    expect(r).toEqual({ criada: false, motivo: "aplicado_automaticamente", email: "ana@exemplo.com" });
    expect(atualizacoes).toHaveLength(1);
    expect(atividades).toHaveLength(0);
  });

  it("ficha JÁ COM e-mail: o e-mail existente não é sobrescrito, vira proposta", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      { ...FICHA_VAZIA, email: "antigo@exemplo.com" },
      { settings: EMAIL_LIGADO },
    );

    const r = await proporEmail(db, "novo@exemplo.com");

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes, "nenhum UPDATE sai daqui — sobrescrever é o defeito").toHaveLength(0);
    expect(inseridas).toHaveLength(1);
    expect(inseridas[0]).toMatchObject({
      campo: "email",
      valor_proposto: "novo@exemplo.com",
      valor_anterior: "antigo@exemplo.com",
    });
  });

  it("o MESMO e-mail que já está na ficha não vira nada — nem escrita, nem proposta", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      { ...FICHA_VAZIA, email: "ana@exemplo.com" },
      { settings: EMAIL_LIGADO },
    );
    expect(await proporEmail(db, " ANA@exemplo.com ")).toEqual({ criada: false, motivo: "valor_igual_ao_atual" });
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(0);
  });

  it("e-mail de OUTRO contato (23505), corrida perdida e erro de banco viram PROPOSTA", async () => {
    // Corrida: alguém preencheu o e-mail entre a leitura e a escrita (0 linhas).
    const corrida = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO, linhasAtualizadas: 0 });
    const r1 = await proporEmail(corrida.db, "ana@exemplo.com");
    expect(r1.criada, JSON.stringify(r1)).toBe(true);
    expect(corrida.atualizacoes, "a escrita foi tentada, e o banco recusou").toHaveLength(1);
    expect(corrida.inseridas).toHaveLength(1);
    expect(corrida.atividades, "o que não foi gravado não deixa rastro de gravação").toHaveLength(0);

    // Índice parcial `uniq_contacts_org_email`: o e-mail já é de outro contato
    // vivo desta organização. Resolver isso é decisão humana (juntar as fichas).
    const duplicado = dbDeTelefone(
      { ...FICHA_VAZIA },
      {
        settings: EMAIL_LIGADO,
        erroNoUpdate: { code: "23505", message: "duplicate key value violates unique constraint" },
      },
    );
    const r2 = await proporEmail(duplicado.db, "ana@exemplo.com");
    expect(r2.criada, JSON.stringify(r2)).toBe(true);
    expect(duplicado.inseridas).toHaveLength(1);
    expect(duplicado.atividades).toHaveLength(0);

    const erro = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: EMAIL_LIGADO, erroNoUpdate: { code: "57014", message: "canceling statement due to timeout" } },
    );
    const r3 = await proporEmail(erro.db, "ana@exemplo.com");
    expect(r3.criada, JSON.stringify(r3)).toBe(true);
    expect(erro.inseridas).toHaveLength(1);
  });

  it("falha ao LER o interruptor lê como desligado: proposta, sem tocar o cadastro", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      { ...FICHA_VAZIA },
      { settings: EMAIL_LIGADO, erroNoInterruptor: { message: "connection reset" } },
    );
    const r = await proporEmail(db, "ana@exemplo.com");
    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(1);
  });

  it("contato ANONIMIZADO: nem escrita, nem proposta, mesmo com a opção ligada", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone(
      { ...FICHA_VAZIA, is_anonymized: true },
      { settings: EMAIL_LIGADO },
    );
    expect(await proporEmail(db, "ana@exemplo.com")).toEqual({ criada: false, motivo: "contato_anonimizado" });
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(0);
  });

  it("valor que não tem forma de e-mail: nada é gravado no cadastro", async () => {
    for (const valor of ["ana arroba exemplo", "ana@exemplo", "ana @exemplo.com", "@exemplo.com"]) {
      const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
      expect(await proporEmail(db, valor), valor).toEqual({ criada: false, motivo: "valor_invalido" });
      expect(atualizacoes, "valor inválido não pode encostar em contacts").toHaveLength(0);
      expect(inseridas).toHaveLength(0);
    }
  });

  // ── O e-mail só entra sozinho quando ESTÁ na mensagem do turno ──────────

  it("chamada SEM turno comprovado (token externo, outro job): proposta, mesmo com a opção ligada", async () => {
    const { db, inseridas, atualizacoes, atividades } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });

    const r = await proporEmail(db, "ana@exemplo.com", "meu e-mail é ana@exemplo.com", { semTurno: true });

    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes, "sem a mensagem do turno o cadastro NÃO pode ser tocado").toHaveLength(0);
    expect(inseridas).toHaveLength(1);
    expect(atividades).toHaveLength(0);
  });

  it("e-mail que NÃO está na mensagem do cliente: proposta — o `trecho` do modelo não vale como prova", async () => {
    for (const mensagem of [
      "Pode mandar para o meu contador, por favor",
      // Parecido não é igual: outro endereço que CONTÉM o proposto.
      "meu e-mail é mariana@exemplo.com.br",
      "ana@exemplo.com.br",
      "",
      null,
    ]) {
      const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
      // O trecho que o modelo escreveu TEM o e-mail; a mensagem real, não.
      const r = await proporEmail(db, "ana@exemplo.com", "meu e-mail é ana@exemplo.com", { mensagem });
      expect(r.criada, `${JSON.stringify(mensagem)} → ${JSON.stringify(r)}`).toBe(true);
      expect(atualizacoes, JSON.stringify(mensagem)).toHaveLength(0);
      expect(inseridas).toHaveLength(1);
    }
  });

  it("e-mail escrito pelo cliente com outra caixa, pontuação ou em volta de texto: gravado", async () => {
    for (const mensagem of [
      "ANA@Exemplo.com",
      "Claro! É ana@exemplo.com.",
      "meu e-mail: <ana@exemplo.com>, pode mandar",
      "segue\nana@exemplo.com\nobrigada",
    ]) {
      const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
      const r = await proporEmail(db, " Ana@Exemplo.com ", undefined, { mensagem });
      expect(r, mensagem).toEqual({ criada: false, motivo: "aplicado_automaticamente", email: "ana@exemplo.com" });
      expect(atualizacoes, mensagem).toHaveLength(1);
      expect(inseridas, mensagem).toHaveLength(0);
    }
  });

  it("a leitura da mensagem que FALHA lê como ausente: proposta, sem tocar o cadastro", async () => {
    const { db, inseridas, atualizacoes } = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
    const r = await proporEmail(db, "ana@exemplo.com", undefined, {
      leitor: async () => {
        throw new Error("connection reset");
      },
    });
    expect(r.criada, JSON.stringify(r)).toBe(true);
    expect(atualizacoes).toHaveLength(0);
    expect(inseridas).toHaveLength(1);
  });

  it("opção DESLIGADA não custa a leitura da mensagem; ligada, lê UMA vez", async () => {
    const leitor = vi.fn(async () => "ana@exemplo.com");
    const desligada = dbDeTelefone({ ...FICHA_VAZIA }, { settings: {} });
    await proporEmail(desligada.db, "ana@exemplo.com", undefined, { leitor });
    expect(leitor, "desligada, nenhuma consulta a mais").not.toHaveBeenCalled();

    const ligada = dbDeTelefone({ ...FICHA_VAZIA }, { settings: EMAIL_LIGADO });
    await proporEmail(ligada.db, "ana@exemplo.com", undefined, { leitor });
    expect(leitor).toHaveBeenCalledTimes(1);

    // Ficha que já tem e-mail nem chega a ler: trocar é sempre proposta.
    leitor.mockClear();
    const comEmail = dbDeTelefone({ ...FICHA_VAZIA, email: "antigo@exemplo.com" }, { settings: EMAIL_LIGADO });
    await proporEmail(comEmail.db, "ana@exemplo.com", undefined, { leitor });
    expect(leitor).not.toHaveBeenCalled();
  });

  // ── As guardas de contato DENTRO do UPDATE ──────────────────────────────

  it("contato bloqueado ou fundido em outro: o UPDATE não casa, e o dado vira proposta (e-mail e telefone)", async () => {
    for (const estado of [{ is_blocked: true }, { is_merged_into: "e4b0b7e0-0000-4000-8000-000000000005" }]) {
      const email = dbDeTelefone({ ...FICHA_VAZIA, ...estado }, { settings: EMAIL_LIGADO });
      const r1 = await proporEmail(email.db, "ana@exemplo.com");
      expect(r1.criada, JSON.stringify({ estado, r1 })).toBe(true);
      expect(email.atualizacoes, "a escrita foi tentada e o banco recusou").toHaveLength(1);
      expect(email.atividades, "nada foi gravado, nada é anunciado").toHaveLength(0);
      expect(email.inseridas).toHaveLength(1);

      const telefone = dbDeTelefone({ ...FICHA_VAZIA, ...estado }, { settings: OPCAO_LIGADA });
      const r2 = await proporDadoDoContato(telefone.db, {
        organizationId: ORG,
        contactId: CONTATO,
        campo: "phone_number",
        valor: "(11) 99999-8888",
      });
      expect(r2.criada, JSON.stringify({ estado, r2 })).toBe(true);
      expect(telefone.atualizacoes).toHaveLength(1);
      expect(telefone.atividades).toHaveLength(0);
      expect(telefone.inseridas).toHaveLength(1);
    }
  });
});
