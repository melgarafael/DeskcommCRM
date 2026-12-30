// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { investigar } from "./investigar";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const id = "44444444-4444-4444-8444-444444444444";
const canal = "55555555-5555-4555-8555-555555555555";
const c = {
  fuso: "America/Sao_Paulo",
  org: "empresa",
  usuario: "gestor",
  requestId: "teste",
  conversa: "conversa",
  caminho: "/app/inbox",
  referencia: vi.fn(),
};
const regra = {
  id,
  name: "Boas-vindas Jade QA",
  is_active: false,
  updated_at: "2026-12-12",
  actions: [
    { type: "send_whatsapp_message", config: { channel_session_id: canal, body: "segredo" } },
  ],
};
const pedido = { alvo: "regra", nome: "Jade QA" } as const;
const contacts = { is_personal: false, organization_id: c.org };
const ultima = {
  contact_id: "pessoa",
  contacts,
  created_at: "2026-12-11T16:00:00Z",
  status: "failed",
  actions_result: [
    {
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "no_phone", body: "segredo" },
      error: "segredo",
    },
    { type: "segredo", status: "segredo", detail: { reason: "segredo" }, error: "segredo" },
  ],
};
function consulta(data: unknown, error: unknown = null) {
  const metodo = () => vi.fn().mockReturnThis();
  return {
    data,
    error,
    select: metodo(),
    eq: metodo(),
    order: metodo(),
    is: metodo(),
    in: metodo(),
    ilike: metodo(),
    limit: metodo(),
    maybeSingle: metodo(),
  };
}
const tabelas = () => ({
  conversations: consulta({ contacts, contact_id: "pessoa", channel_session_id: canal }),
  automation_rules: consulta([regra]),
  automation_rule_runs: consulta(ultima),
  channel_sessions: consulta([
    { status: "WORKING", metadata: { disabled: true, token: "segredo" } },
  ]),
});
let db: ReturnType<typeof tabelas>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: c.org },
    user: { id: c.usuario },
  } as never);
  db = tabelas();
  vi.mocked(createClient).mockResolvedValue({ from: (nome: keyof typeof db) => db[nome] } as never);
});

it("segue a regra, o contato e o canal sem supor que o mesmo contato prova a origem do evento", async () => {
  const leitura = await investigar(c, pedido);
  expect(leitura).toMatchObject({
    ativa_agora: false,
    escopo: "mesmo_contato_sem_prova_de_vinculo_com_a_mensagem",
    ultima_execucao_criada: {
      estado: "Execução sem sucesso",
      criada_em: expect.stringContaining("13:00"),
      fuso: "America/Sao_Paulo",
      primeiros_resultados: [
        { estado: "skipped", motivo: "no_phone" },
        { estado: null, motivo: null },
      ],
    },
    conexao_explicita_nas_acoes_atuais: { transporte_registrado: "Conectado", desativada: true },
    mesma_conexao_da_conversa: true,
  });
  for (const t of Object.values(db)) expect(t.eq).toHaveBeenCalledWith("organization_id", c.org);
  expect(db.automation_rule_runs.eq).toHaveBeenCalledWith("rule_id", id);
  expect(db.automation_rule_runs.eq).toHaveBeenCalledWith("contact_id", "pessoa");
  expect(db.channel_sessions.eq).toHaveBeenCalledWith("id", canal);
  expect(requireRole).toHaveBeenCalledWith("admin", {
    resource: "channel_sessions",
    requestId: c.requestId,
  });
  expect(db.channel_sessions.is).toHaveBeenCalledWith("archived_at", null);
  expect(JSON.stringify([leitura, c.referencia.mock.calls])).not.toContain("segredo");
  expect(c.referencia).toHaveBeenCalledWith({
    nome: regra.name,
    href: "/app/webhooks/automacoes/" + id,
    estado: "Regra pausada",
  });
});

it("distingue falha de consulta e ausência de execução, sem adivinhar o canal", async () => {
  db.automation_rules.data = [
    { ...regra, actions: [{ type: "webhook", config: { channel_session_id: canal } }] },
  ];
  db.automation_rule_runs.data = null;
  const tela = { ...c, caminho: "/app/webhooks/automacoes/" + id };
  expect(await investigar(tela, { alvo: "regra", nome: null })).toMatchObject({
    ultima_execucao_criada: { estado: "sem_execucao_visivel_neste_escopo" },
    conexao_explicita_nas_acoes_atuais: { estado: "sem_vinculo_explicito" },
  });
  expect(db.automation_rules.eq).toHaveBeenCalledWith("id", id);
  expect(db.channel_sessions.select).not.toHaveBeenCalled();
  expect(db.conversations.select).not.toHaveBeenCalled();
  db.automation_rule_runs.error = "segredo";
  expect(await investigar(tela, pedido)).toMatchObject({
    ultima_execucao_criada: { estado: "consulta_indisponivel" },
  });
});

it("recusa conversa pessoal e não amplia a busca", async () => {
  db.conversations.data = { contact_id: "pessoa", contacts: { ...contacts, is_personal: true } };
  expect(await investigar(c, pedido)).toEqual({ estado: "acesso_restrito" });
  expect(db.automation_rules.select).not.toHaveBeenCalled();
});
it.each([null, { ...contacts, is_personal: true }, { ...contacts, organization_id: "outra" }])(
  "não expõe execução de contato sem acesso",
  async (contato) => {
    db.automation_rule_runs.data = { ...ultima, contacts: contato };
    expect(await investigar({ ...c, caminho: "/app/tasks" }, pedido)).toMatchObject({
      ultima_execucao_criada: { estado: "acesso_restrito" },
    });
  },
);
it("não escolhe um homônimo nem aceita curinga", async () => {
  db.automation_rules.data = [regra, regra];
  expect(await investigar(c, { ...pedido, nome: "*x" })).toEqual({ estado: "refine_o_nome" });
  expect(await investigar(c, pedido)).toEqual({ estado: "varias_regras_refine_o_nome" });
  expect(db.automation_rule_runs.select).not.toHaveBeenCalled();
});
it.each([
  ["outra", c.usuario],
  [c.org, "outro"],
])("reconfere empresa e usuário para a leitura do canal", async (orgId, id) => {
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: true, org: { orgId }, user: { id } } as never);
  expect(
    await investigar({ ...c, caminho: "/app/tasks" }, { alvo: "conexao", nome: "Atendimento" }),
  ).toMatchObject({ conexao: { estado: "acesso_restrito" } });
  expect(db.channel_sessions.select).not.toHaveBeenCalled();
});
