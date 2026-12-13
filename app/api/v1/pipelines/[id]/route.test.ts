import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import { ORG_ID, OUTRA_ORG, PIPE, authOk, funilRow, makeDb, negocio, type Registro } from "@/tests/helpers/stages-db-double";

const OUTRO = "55555555-5555-4555-8555-555555555555";
const TERCEIRO = "66666666-6666-4666-8666-666666666666";

const ctx = (id = OUTRO) => ({ params: Promise.resolve({ id }) });

function reqPatch(body: unknown, id = OUTRO) {
  return new NextRequest(`http://localhost/api/v1/pipelines/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function reqDelete(id = OUTRO, qs = "") {
  return new NextRequest(`http://localhost/api/v1/pipelines/${id}${qs}`, { method: "DELETE" });
}

/** Dois funis ativos: o padrão e um comum — o mínimo para arquivar sem cair na regra do último. */
const doisFunis = () => [
  funilRow({ id: PIPE, name: "Pedidos", slug: "pedidos", position: 1000, is_default: true }),
  funilRow({ id: OUTRO, name: "Clínica", slug: "clinica", position: 2000 }),
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/v1/pipelines/[id]", () => {
  it("exige manager", async () => {
    authOk();
    makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    await PATCH(reqPatch({ name: "Consultório" }), ctx());
    expect(vi.mocked(requireRole).mock.calls[0]?.[0]).toBe("manager");
  });

  it("sem auth → repassa a resposta, sem escrever", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: fail("unauthenticated", "Auth required.", 401, {}),
    });
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    expect((await PATCH(reqPatch({ name: "X" }), ctx())).status).toBe(401);
    expect(db.escritas).toEqual([]);
  });

  it("renomeia, filtrando pela organização do JWT", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ name: "Consultório" }), ctx());

    expect(res.status).toBe(200);
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]?.patch).toEqual({ name: "Consultório" });
    expect(db.escritas[0]?.filtros).toContainEqual(["organization_id", ORG_ID]);
  });

  it("renomear para nome já usado → 422 e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ name: "Pedidos" }), ctx());
    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  /**
   * ⭐ `uniq_crm_pipelines_org_default` é imediato: marcar o novo antes de
   * liberar o antigo é um 23505 cru na cara de quem só queria trocar o padrão.
   */
  it("tornar padrão → LIBERA o anterior antes de marcar o novo", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    await PATCH(reqPatch({ is_default: true }), ctx());

    expect(db.escritas.map((e) => [e.filtros.find(([c]) => c === "id")?.[1], e.patch])).toEqual([
      [PIPE, { is_default: false }],
      [OUTRO, { is_default: true }],
    ]);
    // Sequencial, não em paralelo: em paralelo o banco veria os dois padrões juntos.
    expect(db.eventos).toEqual([
      "start:crm_pipelines:0",
      "end:crm_pipelines:0",
      "start:crm_pipelines:1",
      "end:crm_pipelines:1",
    ]);
  });

  it("desmarcar o padrão → 422: o padrão se muda, não se apaga", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ is_default: false }, PIPE), ctx(PIPE));
    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  it("reordenar recalcula position entre os vizinhos", async () => {
    authOk();
    const db = makeDb({
      pipelines: [...doisFunis(), funilRow({ id: TERCEIRO, name: "Obras", slug: "obras", position: 3000 })],
    });
    const { PATCH } = await import("./route");
    // "Obras" passa a ficar depois de "Pedidos" (1000), antes de "Clínica" (2000).
    const res = await PATCH(reqPatch({ depois_de: PIPE }, TERCEIRO), ctx(TERCEIRO));

    expect(res.status).toBe(200);
    const patch = db.escritas[0]?.patch as { position: number };
    expect(patch.position).toBeGreaterThan(1000);
    expect(patch.position).toBeLessThan(2000);
  });

  it("depois_de: null joga o funil para o topo da lista", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    await PATCH(reqPatch({ depois_de: null }), ctx());
    expect((db.escritas[0]?.patch as { position: number }).position).toBeLessThan(1000);
  });

  it("vizinho que não está mais na lista → 422", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ depois_de: "sumiu" }), ctx());
    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  it("funil de outra organização → 404 e NENHUMA escrita", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis().map((f) => ({ ...f, organization_id: OUTRA_ORG })),
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ name: "X" }), ctx());
    expect(res.status).toBe(404);
    expect(db.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("funil arquivado não se edita → 409", async () => {
    // Alcançável sem má-fé: uma aba aberta antes de o funil ser arquivado.
    authOk();
    const db = makeDb({
      pipelines: [doisFunis()[0]!, { ...doisFunis()[1]!, is_archived: true }],
    });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ name: "X" }), ctx());
    expect(res.status).toBe(409);
    expect(db.escritas).toEqual([]);
  });

  it("corpo vazio → 422", async () => {
    authOk();
    makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    expect((await PATCH(reqPatch({}), ctx())).status).toBe(422);
  });

  /**
   * OS ATALHOS DO CARD NÃO ENTRAM POR AQUI (issue #3487) — e a recusa é 422.
   *
   * A porta de escrita do `settings` do funil continua sendo UMA
   * (`updatePipelineConfig`, validada por `pipelineConfigPatchSchema`, que recusa
   * `javascript:`). Esta rota é `.strict()` e não conhece a chave: um cliente que
   * tente gravar o atalho por aqui recebe 422 e **nenhuma escrita**.
   *
   * A #4043 abriu uma porta ESTREITA e nomeada (`ordem_dos_campos`), e não uma
   * paralela: ela só permuta as chaves que já existem, com os objetos que já
   * estão gravados — não cria, não apaga e não reescreve atributo. `atalhos`
   * continua fora porque é CONTEÚDO, e conteúdo passa pela régua da action.
   */
  it("tentar gravar `atalhos` por esta rota → 422 e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      reqPatch({
        atalhos: [{ rotulo: "Armadilha", icone: "link", url: "javascript:alert(1)" }],
      }),
      ctx(),
    );
    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });

  it("emite audit pipeline.updated", async () => {
    authOk();
    makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    await PATCH(reqPatch({ name: "Consultório" }), ctx());
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "pipeline.updated", resourceId: OUTRO }),
    );
  });

  /** Dois funis, o comum arquivado — o estado em que a gaveta do arquivo opera. */
  const comArquivado = () => [
    doisFunis()[0]!,
    { ...doisFunis()[1]!, is_archived: true },
  ];

  /**
   * #979 — a porta de volta. O funil arquivado só aceita ISTO, e sozinho no
   * pedido: é a única escrita que o `bodySchema` novo libera num funil que
   * sumiu da lista, e ela é o que o botão "Tirar do arquivo" manda.
   */
  it("is_archived: false sozinho → TIRA DO ARQUIVO e emite pipeline.unarchived", async () => {
    authOk();
    const db = makeDb({ pipelines: comArquivado() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ is_archived: false }), ctx());

    expect(res.status).toBe(200);
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]).toMatchObject({ tipo: "update", patch: { is_archived: false } });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pipeline.unarchived" }));

    // A resposta traz as DUAS listas: o funil voltou para a de trabalho e sumiu
    // do arquivo — sem isso a gaveta mostraria o estado anterior.
    const body = (await res.json()).data as {
      pipelines: Array<{ id: string }>;
      arquivados: Array<{ id: string }>;
    };
    expect(body.pipelines.map((f) => f.id)).toContain(OUTRO);
    expect(body.arquivados.map((f) => f.id)).not.toContain(OUTRO);
  });

  it("is_archived: true → 422 mandando usar a opção Arquivar, e nenhuma escrita", async () => {
    // Arquivar tem porta própria porque conta as dependências antes; o PATCH
    // não conta nenhuma, e aceitar isto daria a volta em todas elas.
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ is_archived: true }), ctx());
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/Arquivar/i);
    expect(db.escritas).toEqual([]);
  });

  it("desarquivar MISTURADO com outra mudança → 409, e nenhuma escrita", async () => {
    // Quem montou pedido misto está com tela antiga: nome e posição seriam
    // validados contra a lista de ATIVOS, da qual o alvo ainda não saiu.
    authOk();
    const db = makeDb({ pipelines: comArquivado() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ is_archived: false, name: "Consultório" }), ctx());
    expect(res.status).toBe(409);
    expect(db.escritas).toEqual([]);
  });

  it("is_archived: false em funil que JÁ ESTÁ ATIVO → nenhum write e nenhum audit", async () => {
    // Pedido já atendido: uma aba velha mandando "tire do arquivo" num funil
    // que nunca saiu da lista não pode virar escrita nem linha de auditoria.
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ is_archived: false }), ctx());
    expect(res.status).toBe(200);
    expect(db.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/pipelines/[id]", () => {
  it("arquiva: marca is_archived e NÃO apaga", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(), ctx());

    expect(res.status).toBe(200);
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]).toMatchObject({ tipo: "update", patch: { is_archived: true } });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pipeline.archived" }));
  });

  it("arquiva funil COM negócios — o histórico continua de pé", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis(),
      leads: [negocio("l1", "e1", { pipeline_id: OUTRO })],
    });
    const { DELETE } = await import("./route");
    expect((await DELETE(reqDelete(), ctx())).status).toBe(200);
    expect(db.escritas[0]?.patch).toEqual({ is_archived: true });
  });

  it("último funil ativo → 422 e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: [funilRow({ id: OUTRO, name: "Clínica", is_default: true })] });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(), ctx());
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/único/i);
    expect(db.escritas).toEqual([]);
  });

  it("funil padrão → 422 mandando eleger outro antes", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(PIPE), ctx(PIPE));
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/padrão/i);
    expect(db.escritas).toEqual([]);
  });

  /**
   * ⭐ `webhook_sources.default_pipeline_id` é `ON DELETE CASCADE`: sem esta
   * recusa, arrumar o quadro derrubaria o formulário público do cliente.
   */
  it("destino de fonte de webhook → 422 NOMEANDO a fonte, e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis(),
      webhookSources: [
        { id: "w1", name: "Landing page", default_pipeline_id: OUTRO, organization_id: ORG_ID },
      ],
    });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(), ctx());
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/Landing page/);
    expect(db.escritas).toEqual([]);
  });

  /** O `pipeline_id` mora dentro de jsonb, sem FK: o banco não defende nada aqui. */
  it("alvo de automação ATIVA → 422 nomeando a regra", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis(),
      automationRules: [
        {
          id: "r1",
          name: "Lead do site",
          is_active: true,
          organization_id: ORG_ID,
          actions: [{ type: "create_or_move_lead", config: { pipeline_id: OUTRO, stage_id: "s1" } }],
        },
      ],
    });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(), ctx());
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/Lead do site/);
    expect(db.escritas).toEqual([]);
  });

  it("automação INATIVA não impede o arquivamento — ela não move nada hoje", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis(),
      automationRules: [
        {
          id: "r1",
          name: "Desligada",
          is_active: false,
          organization_id: ORG_ID,
          actions: [{ type: "create_or_move_lead", config: { pipeline_id: OUTRO, stage_id: "s1" } }],
        },
      ],
    });
    const { DELETE } = await import("./route");
    expect((await DELETE(reqDelete(), ctx())).status).toBe(200);
    expect(db.escritas[0]?.patch).toEqual({ is_archived: true });
  });

  it("?definitivo=1 com negócios → 422 oferecendo arquivar, e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis(),
      leads: [negocio("l1", "e1", { pipeline_id: OUTRO })],
    });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(OUTRO, "?definitivo=1"), ctx());
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/arquiv/i);
    expect(db.escritas).toEqual([]);
  });

  it("?definitivo=1 com tudo zerado → apaga de verdade e emite pipeline.deleted", async () => {
    authOk();
    const db = makeDb({ pipelines: doisFunis() });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(OUTRO, "?definitivo=1"), ctx());

    expect(res.status).toBe(200);
    expect(db.escritas[0]).toMatchObject({ tipo: "delete", table: "crm_pipelines" });
    expect(db.escritas[0]?.filtros).toContainEqual(["organization_id", ORG_ID]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pipeline.deleted" }));
  });

  it("funil de outra organização → 404 e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({
      pipelines: doisFunis().map((f) => ({ ...f, organization_id: OUTRA_ORG })),
    });
    const { DELETE } = await import("./route");
    expect((await DELETE(reqDelete(), ctx())).status).toBe(404);
    expect(db.escritas).toEqual([]);
  });

  /**
   * #979 — a saída da gaveta do arquivo. O `?definitivo=1` já existia e funcionava;
   * o que faltava era ele ser ALCANÇÁVEL para um funil que está no arquivo, que é
   * exatamente o estado em que ele nunca esteve no escopo de teste.
   */
  it("?definitivo=1 num funil ARQUIVADO sem negócios → apaga e emite pipeline.deleted", async () => {
    authOk();
    const db = makeDb({
      pipelines: [doisFunis()[0]!, { ...doisFunis()[1]!, is_archived: true }],
    });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(OUTRO, "?definitivo=1"), ctx());

    expect(res.status).toBe(200);
    expect(db.escritas[0]).toMatchObject({ tipo: "delete", table: "crm_pipelines" });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pipeline.deleted" }));
  });

  /**
   * #979 — a guarda NÃO afrouxa (nega, e nenhuma escrita sai), mas o CONSELHO
   * precisa servir a quem clicou do lugar certo. O botão que provocou esta
   * recusa está dentro da gaveta do arquivo: mandar "arquive em vez de excluir"
   * para um funil que já está arquivado é o beco sem saída da issue.
   */
  it("?definitivo=1 num funil ARQUIVADO com negócios → 422 que não manda arquivar de novo", async () => {
    authOk();
    const db = makeDb({
      pipelines: [doisFunis()[0]!, { ...doisFunis()[1]!, is_archived: true }],
      leads: [negocio("l1", "e1", { pipeline_id: OUTRO })],
    });
    const { DELETE } = await import("./route");
    const res = await DELETE(reqDelete(OUTRO, "?definitivo=1"), ctx());

    expect(res.status).toBe(422);
    const msg = (await res.json()).error.message as string;
    expect(msg).toMatch(/1 negócio/);
    expect(msg).toMatch(/já está no arquivo/i);
    expect(msg).not.toMatch(/Arquive em vez de excluir/);
    expect(db.escritas).toEqual([]);
  });
});


/**
 * A ORDEM DOS CAMPOS PELA API (#4043).
 *
 * O defeito que estes testes trancam: o `PATCH` era `.strict()` e não conhecia
 * `settings`, então reordenar campo por integração (ou por token) só era
 * possível removendo e recriando o campo — perdendo opções (297 e 756 no
 * relato), `mostrar_quando`, `obrigatorio_em`, `allow_new` e `multiple`.
 *
 * A porta que se abre é ESTREITA de propósito: `ordem_dos_campos` é a lista das
 * CHAVES na ordem nova, não o objeto do campo. Não há como criar, apagar nem
 * reescrever atributo por aqui — só permutar o que já existe. Permutação que
 * não seja EXATA (chave inventada, campo ausente, chave repetida) é recusada
 * com 400 e sem escrita, e não uma lista truncada gravada em silêncio.
 */
describe("PATCH /api/v1/pipelines/[id] — ordem dos campos personalizados (#4043)", () => {
  /** O caso do relato, reduzido: três campos e o de destino cheio de atributo. */
  const CLIENTE = { key: "cliente", label: "Cliente", type: "text" };
  const DESTINO = {
    key: "destino",
    label: "Destino",
    type: "searchable_select",
    allow_new: true,
    multiple: true,
    escopo: "negocio",
    options: [
      { value: "nyc", label: "Nova York", aliases: ["NY", "NYC"] },
      { value: "lis", label: "Lisboa" },
    ],
    mostrar_quando: {
      modo: "qualquer",
      condicoes: [
        { campo: "tipo", operador: "igual", valor: "Pacote" },
        { campo: "tipo", operador: "igual", valor: "Aéreo" },
      ],
    },
    obrigatorio_em: { etapas: [PIPE], ao_ganhar: true },
  };
  const HOSPEDAGEM = {
    key: "hospedagem",
    label: "Hospedagem",
    type: "select",
    options: [{ value: "hotel-a", label: "Hotel A" }],
  };

  const funilComCampos = () =>
    funilRow({
      id: OUTRO,
      name: "Clínica",
      slug: "clinica",
      position: 2000,
      // `reabertura` fica ao lado de `fields` de propósito: a escrita da ordem
      // não pode apagar as outras chaves do `settings`.
      settings: { fields: [CLIENTE, DESTINO, HOSPEDAGEM], reabertura: { ativa: true } },
    });

  const comCampos = () => [doisFunis()[0]!, funilComCampos()];

  /** O `settings` que a rota mandou gravar. */
  function settingsGravado(db: Registro): { fields: Array<Record<string, unknown>>; reabertura?: unknown } {
    const patch = db.escritas[0]?.patch;
    if (!patch || Array.isArray(patch)) throw new Error("nenhuma escrita de settings saiu");
    return patch.settings as { fields: Array<Record<string, unknown>>; reabertura?: unknown };
  }

  it("grava a ordem nova, preserva cada atributo e o card passa a ler nessa ordem", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");

    const res = await PATCH(reqPatch({ ordem_dos_campos: ["hospedagem", "destino", "cliente"] }), ctx());
    expect(res.status).toBe(200);

    // UMA escrita, um UPDATE: recriar o campo seria um delete+insert com opção
    // nova, e é justamente o contorno que a issue pede para acabar.
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]).toMatchObject({ tipo: "update", table: "crm_pipelines" });
    expect(db.escritas[0]?.filtros).toContainEqual(["organization_id", ORG_ID]);

    const gravado = settingsGravado(db);
    expect(gravado.fields.map((f) => f.key)).toEqual(["hospedagem", "destino", "cliente"]);
    // Byte a byte: opções com apelido, `mostrar_quando` com duas condições,
    // `obrigatorio_em`, `allow_new`, `multiple` e `escopo` seguem idênticos.
    expect(gravado.fields[1]).toEqual(DESTINO);
    // O resto do `settings` não foi tocado.
    expect(gravado.reabertura).toEqual({ ativa: true });

    // E o card: ele desenha na ordem do array, lida por `camposDoFunil`.
    const linha = db.tabelas.crm_pipelines.find((p) => p.id === OUTRO);
    expect(camposDoFunil(linha?.settings as Record<string, unknown>).map((c) => c.key)).toEqual([
      "hospedagem",
      "destino",
      "cliente",
    ]);
  });

  it("ordem em que o card já estava é aceita — reenviar a mesma ordem não é erro", async () => {
    authOk();
    makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ ordem_dos_campos: ["cliente", "destino", "hospedagem"] }), ctx());
    expect(res.status).toBe(200);
  });

  it("chave inventada → 400, citando a chave, e nenhuma escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      reqPatch({ ordem_dos_campos: ["hospedagem", "cliente", "cruzeiro"] }),
      ctx(),
    );

    expect(res.status).toBe(400);
    const msg = (await res.json()).error.message as string;
    expect(msg).toContain("cruzeiro");
    // Gravar assim criaria um lugar para um campo que não existe e o card
    // passaria a desenhar nada ali.
    expect(db.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("campo deixado de fora → 400: a ordem não pode APAGAR campo", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ ordem_dos_campos: ["hospedagem", "cliente"] }), ctx());

    expect(res.status).toBe(400);
    const msg = (await res.json()).error.message as string;
    // Sem esta guarda, "destino" sumiria do `settings.fields` — e o valor já
    // gravado nos negócios ficaria sem definição no card.
    expect(msg).toContain("destino");
    expect(db.escritas).toEqual([]);
  });

  it("ordem vazia num funil com campos → 400 (não é 'apague todos')", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    expect((await PATCH(reqPatch({ ordem_dos_campos: [] }), ctx())).status).toBe(400);
    expect(db.escritas).toEqual([]);
  });

  it("chave repetida na ordem → 400: dois campos não ocupam a mesma posição", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      reqPatch({ ordem_dos_campos: ["destino", "destino", "cliente"] }),
      ctx(),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain("destino");
    expect(db.escritas).toEqual([]);
  });

  it("funil sem campo personalizado → 400 legível, sem escrita", async () => {
    authOk();
    // O funil padrão da org nasce SEM `settings.fields` — é o caso de quem nunca
    // abriu o editor de campos.
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ ordem_dos_campos: ["cliente"] }, PIPE), ctx(PIPE));
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/não tem campos personalizados/i);
    expect(db.escritas).toEqual([]);
  });

  it("funil de OUTRA organização → 404 e nenhuma escrita", async () => {
    authOk();
    const alheio = { ...funilComCampos(), organization_id: OUTRA_ORG };
    const db = makeDb({ pipelines: [doisFunis()[0]!, alheio] });
    const { PATCH } = await import("./route");
    const res = await PATCH(reqPatch({ ordem_dos_campos: ["cliente", "destino", "hospedagem"] }), ctx());

    // 404, e não 403: dizer "existe, mas não é seu" já vaza a existência.
    expect(res.status).toBe(404);
    expect(db.escritas).toEqual([]);
  });

  it("reordenar junto com renomear sai numa ÚNICA escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    const res = await PATCH(
      reqPatch({ name: "Consultório", ordem_dos_campos: ["destino", "cliente", "hospedagem"] }),
      ctx(),
    );

    expect(res.status).toBe(200);
    expect(db.escritas).toHaveLength(1);
    expect(db.escritas[0]?.patch).toMatchObject({ name: "Consultório" });
    expect(settingsGravado(db).fields.map((f) => f.key)).toEqual([
      "destino",
      "cliente",
      "hospedagem",
    ]);
  });

  it("a auditoria registra a ORDEM, não as opções dos campos", async () => {
    authOk();
    makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    await PATCH(reqPatch({ ordem_dos_campos: ["hospedagem", "cliente", "destino"] }), ctx());

    type MetadataDeAuditoria = {
      pedido?: unknown;
      updates?: Array<{ patch: Record<string, unknown> }>;
    };
    const chamada = vi.mocked(audit).mock.calls.at(-1)?.[0];
    const metadata = chamada?.metadata as MetadataDeAuditoria | undefined;

    expect(metadata?.pedido).toMatchObject({
      ordem_dos_campos: ["hospedagem", "cliente", "destino"],
    });
    // A linha de auditoria diz O QUE mudou. Duplicar ali as 756 opções do campo
    // encheria a tabela para responder a mesma pergunta que a ordem já responde.
    expect(metadata?.updates?.every((u) => u.patch.settings === undefined)).toBe(true);
  });

  it("ordem com chave fora da régua de chave de campo → 422 do schema, sem escrita", async () => {
    authOk();
    const db = makeDb({ pipelines: comCampos() });
    const { PATCH } = await import("./route");
    // A chave é a mesma régua do `customFieldSchema`: não é nome livre.
    const res = await PATCH(reqPatch({ ordem_dos_campos: ["destino", "com espaço"] }), ctx());
    expect(res.status).toBe(422);
    expect(db.escritas).toEqual([]);
  });
});

// Este teste isola o handler; autoridade de suporte é exercitada na suíte própria.
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/impersonate/support")>(),
  requireSupportWrite: vi.fn(async () => null),
  authenticatedSessionId: vi.fn(async () => "f2200000-0000-4000-8000-000000000099"),
}));