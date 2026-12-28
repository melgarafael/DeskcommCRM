// @vitest-environment node
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { passoCadastro, passoAcaoCampanha } from "./cadastro-comercial-schema";
import { prepararCadastro, revisarCadastro } from "./cadastro-comercial";
import { FILTRO_VAZIO } from "@/lib/campanhas/audiencia";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { revisarAcaoCampanha } from "./acao-de-campanha";
import { consultarComercial } from "./consulta-comercial";
import { requireRole } from "@/lib/auth/require-role";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "BRL" }));
const org = randomUUID(),
  usuario = randomUUID();
function contexto(tabelas: Record<string, unknown[]>) {
  const from = vi.fn((tabela: string) => {
    const linhas = tabelas[tabela] ?? [];
    let unica = false;
    const qry = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      ilike: vi.fn().mockReturnThis(),
      maybeSingle() {
        unica = true;
        return this;
      },
      throwOnError: async () => ({ data: unica ? (linhas[0] ?? null) : linhas }),
    };
    return qry;
  });
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "admin" },
    user: { id: usuario },
  } as never);
  return { org, usuario, requestId: randomUUID(), db: { from } } as unknown as ContextoPlano;
}
it("exige a elegibilidade atual de cada destinatário antes de autorizar o envio", async () => {
  const id = randomUUID();
  const pessoa = {
    id: randomUUID(),
    name: "Contato de prova",
    phone_number: "+15550100000",
    consent: { marketing: { granted_at: "2030-01-01" } },
  };
  const destinatarios = [
    {
      id: randomUUID(),
      contact_id: pessoa.id,
      recipient_address: pessoa.phone_number,
      eligibility_status: "eligible",
      status: "pending",
    },
  ];
  const publico = { ...FILTRO_VAZIO, com_todas_tags: ["retorno"] };
  const campanha = {
    id,
    updated_at: "2030-01-01",
    name: "Retorno",
    status: "ready",
    message_mode: "text",
    message_body: "Olá",
    channel_session_id: randomUUID(),
    email_subject: null,
    base_legal: "consent",
    lia_ref: null,
    audience_filter: publico,
    snapshot_total: 1,
    snapshot_eligible: 1,
    snapshot_excluded: 0,
  };
  const tabelas: Record<string, unknown[]> = {
    campaigns: [campanha],
    channel_sessions: [{ display_name: "Comercial" }],
    campaign_recipients: destinatarios,
    contacts: [pessoa],
  };
  const c = contexto(tabelas);
  const passo = passoAcaoCampanha.parse({
    tipo: "acao_campanha",
    acao: "iniciar",
    id,
    operacao: randomUUID(),
    versao: campanha.updated_at,
    nome: campanha.name,
    canal: "Comercial",
    mensagem: campanha.message_body,
    assunto: null,
    baseLegal: "consent",
    referencia: null,
    incluir: ["retorno"],
    excluir: [],
    total: 1,
    elegiveis: 1,
    excluidos: 0,
    motivos: {},
    amostra: [pessoa.name],
    assinaturaDoPublico: hashDoCorpo(destinatarios),
  });
  await expect(revisarAcaoCampanha(c, passo)).resolves.toBeUndefined();
  for (const consent of [{}, { marketing: { granted: false } }]) {
    tabelas.contacts = [{ ...pessoa, consent }];
    await expect(revisarAcaoCampanha(c, passo)).rejects.toThrow("consentimento");
  }
  tabelas.contacts = [pessoa];
  tabelas.campaign_suppressions = [{ id: randomUUID() }];
  await expect(revisarAcaoCampanha(c, passo)).rejects.toThrow("consentimento");
});
it("preserva a assinatura ao reler no JSONB vários motivos de exclusão", () => {
  for (const motivos of [
    passoCadastro.shape.publico.unwrap().shape.motivos,
    passoAcaoCampanha.shape.motivos,
  ]) {
    expect(JSON.stringify(motivos.parse({ suprimido: 1, opt_out: 2 }))).toBe(
      JSON.stringify(motivos.parse({ opt_out: 2, suprimido: 1 })),
    );
  }
});
it("vincula o produto revisado à proposta e recusa a confirmação quando o preço mudou", async () => {
  const dados: Record<string, unknown[]> = {
    crm_leads: [{ id: randomUUID(), contact_id: randomUUID(), contacts: { name: "Joana" } }],
  };
  const c = contexto(dados);
  const produto = await prepararCadastro(c, {
    tipo: "produto",
    nome: "Revisão",
    codigo: "REV",
    preco_cents: 25000,
    estoque: null,
  });
  const proposta = await prepararCadastro(
    c,
    {
      tipo: "proposta",
      nome: "Revisão anual",
      negocio: "Orçamento",
      validade: "2030-11-01",
      condicoes: null,
      itens: [
        { codigo_produto: "REV", descricao: "Revisão", quantidade: 2, preco_unitario_cents: 25000 },
      ],
    },
    [produto],
  );
  expect(proposta.produtos).toEqual([produto.id]);
  await expect(revisarCadastro(c, proposta, [produto])).resolves.toBeUndefined();
  dados.catalog_products = [{ id: produto.id, preco_cents: 25001, moeda: "BRL" }];
  await expect(revisarCadastro(c, proposta)).rejects.toThrow("preço do produto");
  dados.catalog_products = [{ id: produto.id, preco_cents: 25000, moeda: "BRL" }];
  await expect(revisarCadastro(c, proposta)).resolves.toBeUndefined();
});
it("recusa consulta em uma tela invisível sem tocar no banco e exige o papel da prospecção", async () => {
  const c = contexto({});
  await expect(consultarComercial(c, { area: "propostas", nome: null }, [])).rejects.toThrow(
    "permissão",
  );
  vi.mocked(requireRole)
    .mockResolvedValueOnce({ ok: true, org: { orgId: org }, user: { id: usuario } } as never)
    .mockResolvedValueOnce({ ok: false } as never);
  await expect(
    consultarComercial(c, { area: "prospeccao", nome: null }, ["/app/prospecting"]),
  ).rejects.toThrow("permissão");
  expect(c.db.from).not.toHaveBeenCalled();
});
