// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { investigar } from "../investigar";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const org = "empresa",
  contato = "contato",
  conversa = "conversa",
  usuario = "operador";
const inscricao = "11111111-1111-4111-8111-111111111111";
const fonte = vi.fn();
const contexto = {
  org,
  usuario,
  conversa,
  caminho: "/app/inbox",
  requestId: "req",
  referencia: fonte,
};
const consultar = () => investigar(contexto, { alvo: "rotina", nome: null });
const liberado = { ok: true, org: { orgId: org }, user: { id: usuario } };
const acao = {
  type: "start_message_flow",
  status: "success",
  detail: { enrollment_id: inscricao, body: "texto privado" },
};
const filtro = vi.fn();
const tabelas = vi.fn();
type Linha = Record<string, unknown>;
function preparar() {
  const dados: Record<string, Linha[]> = {
    conversations: [
      {
        id: conversa,
        contact_id: contato,
        channel: "chat",
        contacts: { is_personal: false, organization_id: org },
      },
    ],
    messages: [
      {
        id: "mensagem",
        conversation_id: conversa,
        direction: "inbound",
        sent_at: "2026-12-14T09:00:00Z",
      },
    ],
    job_queue: [],
    crm_leads: [],
    ai_agent_runs: [
      {
        conversation_id: conversa,
        inbound_message_id: "mensagem",
        is_dry_run: false,
        status: "completed",
      },
    ],
    event_log: [
      {
        id: "evento",
        entity_kind: "message",
        entity_id: "mensagem",
        event_type: "message.received",
        payload: { conversation_id: conversa, contact_id: contato },
      },
    ],
    automation_rule_runs: [
      {
        contact_id: contato,
        event_id: "evento",
        regra: { id: "regra", name: "Retorno", organization_id: org },
        status: "success",
        actions_result: [acao],
      },
    ],
    followup_enrollments: [
      {
        id: inscricao,
        contact_id: contato,
        conversation_id: conversa,
        status: "paused_manual",
        next_eval_at: null,
      },
    ],
  };
  const falhas = new Set<string>();
  vi.mocked(createClient).mockResolvedValue({
    from: (t: string) => {
      tabelas(t);
      let linhas: Linha[] = dados[t]!.map((l) => ({ organization_id: org, ...l }));
      const filtrar = (chave: string, valores: unknown[]) => {
        filtro(t, chave, valores);
        linhas = linhas.filter((l) =>
          valores.includes(chave.split(/\.|->>?/).reduce<unknown>((v, k) => (v as Linha)?.[k], l)),
        );
        return q;
      };
      const resposta = (data: unknown) => ({
        data,
        error: falhas.has(t) ? { message: "texto privado" } : null,
      });
      const q = {
        select: () => q,
        throwOnError: async () => {
          if (falhas.has(t)) throw Error("indisponível");
          return {
            data: linhas.map((l) => ({
              ...l,
              origem: (l.payload as { service_origin?: { event_id: string } })?.service_origin
                ?.event_id,
              adicionadas: (l.payload as { added_tags?: string[] })?.added_tags,
            })),
          };
        },
        order: () => q,
        eq: (k: string, v: unknown) => (k === "historico.organization_id" || k.startsWith("envio.") ? q : filtrar(k, [v])),
        in: filtrar,
        limit: (n: number, opts?: { referencedTable: string }) => {
          if (!opts?.referencedTable) linhas = linhas.slice(0, n);
          return q;
        },
        maybeSingle: () => Promise.resolve(resposta(linhas[0] ?? null)),
        then: (fn: (r: unknown) => unknown) => Promise.resolve(resposta(linhas)).then(fn),
      };
      return q;
    },
  } as never);
  return { dados, falhas };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue(liberado as never);
});

it("reúne a execução do agente e o follow-up da regra vinculados à mesma entrada", async () => {
  const { dados } = preparar();
  dados.automation_rule_runs!.unshift({
    ...dados.automation_rule_runs![0],
    event_id: "evento-antigo",
    status: "failed",
  });
  const r = await consultar();
  expect(r).toMatchObject({
    execucao: "completed",
    rotina: {
      estado: "execucoes_vinculadas_a_entrada",
      parcial: false,
      regras: [
        {
          nome: "Retorno",
          estado: "success",
          inicios_de_fluxo: [{ ordem: 1, acompanhamento: "Pausado por uma pessoa" }],
        },
      ],
    },
  });
  expect(fonte).toHaveBeenCalledWith(
    expect.objectContaining({ href: "/app/ai/followups/enrollments/" + inscricao }),
  );
  for (const t of ["event_log", "automation_rule_runs", "followup_enrollments"]) {
    expect(filtro).toHaveBeenCalledWith(t, "organization_id", [org]);
  }
  expect(filtro).toHaveBeenCalledWith("automation_rule_runs", "event_id", ["evento"]);
  expect(JSON.stringify(r)).not.toContain("texto privado");
});
it.each([
  ["reactivity_replied", "reactivity_replied"],
  ["inbound_de_robo_ignorado", "inbound_de_robo_ignorado"],
  ["reactivity_opted_out", "reactivity_opted_out"],
  ["inbound_woke", "inbound_woke"],
  ["conteudo_arbitrario", "outro_evento"],
])("expõe somente o evento de recuperação reconhecido na inscrição (%s)", async (evento, esperado) => {
  const { dados } = preparar();
  const em = "2026-12-15T13:10:00Z";
  dados.followup_enrollments![0]!.historico = [
    { event_type: evento, created_at: em, payload: { body: "texto privado" } },
  ];
  const resultado = await consultar();
  expect(resultado).toMatchObject({
    rotina: { regras: [{ inicios_de_fluxo: [{ ultimo_evento: { tipo: esperado, em } }] }] },
  });
  expect(JSON.stringify(resultado)).not.toMatch(/texto privado|conteudo_arbitrario/);
});

it("informa o motivo do motor e só consulta inscrições de ações bem-sucedidas", async () => {
  const { dados } = preparar();
  dados.automation_rule_runs![0]!.actions_result = [
    { ...acao, status: "skipped", detail: { reason: "flow_not_active", enrollment_id: inscricao } },
  ];
  expect(await consultar()).toMatchObject({
    rotina: { regras: [{ inicios_de_fluxo: [{ estado: "skipped", motivo: "flow_not_active" }] }] },
  });
  expect(tabelas).not.toHaveBeenCalledWith("followup_enrollments");
});
it.each([
  ["organization_id", "outra"],
  ["conversation_id", "outra"],
  ["contact_id", "outro"],
  ["id", "outro"],
])("ignora inscrição fora do vínculo por %s", async (campo, valor) => {
  const { dados } = preparar();
  dados.followup_enrollments![0]![campo] = valor;
  expect(await consultar()).toMatchObject({
    rotina: {
      regras: [
        { inicios_de_fluxo: [{ acompanhamento: "inscricao_nao_confirmada_nesta_conversa" }] },
      ],
    },
  });
  expect(fonte.mock.calls.flat()).not.toContainEqual(
    expect.objectContaining({ nome: "Follow-up" }),
  );
});
it("preserva as demais leituras diante de falha na consulta da inscrição", async () => {
  preparar().falhas.add("followup_enrollments");
  expect(await consultar()).toMatchObject({
    execucao: "completed",
    rotina: { regras: [{ inicios_de_fluxo: [{ acompanhamento: "leitura_indisponivel" }] }] },
  });
});
function cadeia() {
  const { dados, falhas } = preparar();
  dados.job_queue!.push({
    id: "job",
    kind: "inbound_turn",
    contact_id: contato,
    payload: { conversation_id: conversa, inbound_message_id: "mensagem" },
  });
  dados.event_log!.push({
    id: "tag",
    entity_kind: "contact",
    entity_id: contato,
    event_type: "contact.tag_added",
    metadata: { request_id: "job", actor_type: "ai_agent", via: "mcp" },
    payload: { added_tags: ["Retorno"], tags: ["ANTIGA"] },
  });
  dados.crm_leads!.push({ id: "negocio", contact_id: contato });
  dados.event_log!.push({
    id: "movimento",
    entity_kind: "crm_lead",
    entity_id: "negocio",
    event_type: "lead.stage_changed",
    payload: {
      service_origin: { kind: "event", event_id: "tag", organization_id: org, contact_id: contato },
    },
  });
  dados.automation_rule_runs!.push({
    ...dados.automation_rule_runs![0],
    event_id: "tag",
    regra: { id: "segunda", name: "Regra de retorno", organization_id: org },
    actions_result: [],
    status: "failed",
  });
  return { dados, falhas };
}
const marcada = "05000000-0000-4000-8000-000000000001";
const mensagemDeSaida = "05000000-0000-4000-8000-000000000002";
const conversaDeSaida = "05000000-0000-4000-8000-000000000003";
function prepararRecibos() {
  const { dados, falhas } = cadeia();
  const agendamento = {
    id: marcada,
    status: "confirmed",
    starts_at: "2026-12-16T15:00:00Z",
    contact_id: contato,
    notes: "nota privada",
  };
  dados.calendar_appointments = [agendamento];
  const acoes = [
    {
      type: "send_whatsapp_message",
      status: "skipped",
      detail: { reason: "compromisso_na_agenda", appointment_id: marcada },
    },
    {
      type: "send_ai_message",
      status: "success",
      detail: {
        conversation_id: conversaDeSaida,
        message_id: mensagemDeSaida,
        texto_gerado: "texto privado",
      },
    },
  ];
  dados.automation_rule_runs![1]!.actions_result = acoes;
  const destino = {
    id: mensagemDeSaida,
    conversation_id: conversaDeSaida,
    direction: "outbound",
    contact_id: contato,
    sent_via: "ai",
    status: "sent",
    delivered_at: null as string | null,
    read_at: null as string | null,
    conversa: {
      channel: "whatsapp",
      contact_id: contato,
      organization_id: org,
      contato: { organization_id: org, is_personal: false },
    },
    body: "texto privado",
  };
  dados.messages!.push(destino);
  return { dados, falhas, acoes, agendamento, destino };
}
it("segue os recibos do outro canal e separa os fatos da execução dos estados atuais", async () => {
  const { agendamento, destino } = prepararRecibos();
  const esperar = async (situacao: string, envio: string) => {
    const r = await consultar();
    expect(r).toMatchObject({
      rotina: {
        encadeamento: {
          eventos: [
            {
              regras: [
                {
                  acoes: [
                    {
                      estado: "skipped",
                      motivo: "compromisso_na_agenda",
                      compromisso_do_recibo: {
                        estado: "localizado",
                        situacao_atual: situacao,
                        inicio_atual: agendamento.starts_at,
                      },
                    },
                    {
                      estado: "success",
                      mensagem_do_recibo: {
                        estado: "localizada",
                        canal: "whatsapp",
                        situacao_atual: envio,
                        entrega_registrada_em: destino.delivered_at,
                        leitura_registrada_em: destino.read_at,
                      },
                    },
                  ],
                },
              ],
            },
            {},
          ],
        },
      },
    });
    expect(JSON.stringify(r)).not.toMatch(/nota privada|texto privado|05000000-/);
  };
  await esperar("confirmed", "sent");
  agendamento.status = "cancelled";
  destino.status = "delivered";
  destino.delivered_at = "2026-12-14T09:05:00Z";
  await esperar("cancelled", "delivered");
  destino.status = "read";
  destino.read_at = "2026-12-14T10:00:00Z";
  await esperar("cancelled", "read");
});
it.each([
  "outro contato",
  "outra empresa",
  "outra conversa",
  "pessoal",
  "outra mensagem",
  "entrada",
])("não associa uma saída por coincidência (%s)", async (motivo) => {
  const { destino } = prepararRecibos();
  if (motivo === "outro contato") destino.conversa.contact_id = "outro";
  if (motivo === "outra empresa") destino.conversa.organization_id = "outra";
  if (motivo === "pessoal") destino.conversa.contato.is_personal = true;
  if (motivo === "outra conversa") destino.conversation_id = inscricao;
  if (motivo === "outra mensagem") destino.id = inscricao;
  if (motivo === "entrada") destino.direction = "inbound";
  expect(JSON.stringify(await consultar())).toContain(
    '"mensagem_do_recibo":{"estado":"sem_registro_visivel"}',
  );
});
it("confere também a saída da regra disparada diretamente pela entrada", async () => {
  const { dados, acoes } = prepararRecibos();
  dados.automation_rule_runs![0]!.actions_result = [acoes[1]];
  expect(await consultar()).toMatchObject({
    rotina: {
      regras: [
        {
          outras_acoes: [{ mensagem_do_recibo: { estado: "localizada", situacao_atual: "sent" } }],
        },
      ],
    },
  });
});
it("explicita quando um recibo antigo não identifica a conversa de destino", async () => {
  const { acoes } = prepararRecibos();
  delete acoes[1]!.detail.conversation_id;
  const r = JSON.stringify(await consultar());
  expect(r).toContain('"mensagem_do_recibo":{"estado":"sem_vinculo"}');
});
it("uma agenda restrita não impede conferir a mensagem pelo acesso à Inbox", async () => {
  prepararRecibos();
  vi.mocked(requireRole).mockImplementation(
    async (_papel, op) => (op?.resource === "agenda" ? { ok: false } : liberado) as never,
  );
  const r = JSON.stringify(await consultar());
  expect(r).toContain('"compromisso_do_recibo":{"estado":"acesso_restrito"}');
  expect(r).toContain('"situacao_atual":"sent"');
  expect(tabelas).not.toHaveBeenCalledWith("calendar_appointments");
});
it("uma falha na consulta da agenda preserva o motivo histórico do envio pulado", async () => {
  const { falhas } = prepararRecibos();
  falhas.add("calendar_appointments");
  const r = JSON.stringify(await consultar());
  expect(r).toContain('"motivo":"compromisso_na_agenda"');
  expect(r).toContain('"compromisso_do_recibo":{"estado":"consulta_indisponivel"}');
});
it.each(["id", "contact_id", "organization_id"])(
  "não usa outro compromisso para explicar o recibo (%s)",
  async (campo) => {
    const { agendamento } = prepararRecibos();
    Object.assign(agendamento, { [campo]: "outro" });
    expect(JSON.stringify(await consultar())).toContain(
      '"compromisso_do_recibo":{"estado":"sem_registro_visivel"}',
    );
  },
);

it("liga a ferramenta do turno à etiqueta, à sua regra e à mudança de negócio derivada", async () => {
  cadeia();
  const r = await consultar();
  expect(r).toMatchObject({
    rotina: {
      encadeamento: {
        eventos: [
          {
            origem: "ferramenta_do_agente_nesta_entrada",
            tipo: "contact.tag_added",
            etiquetas_adicionadas: ["Retorno"],
            regras: [{ nome: "Regra de retorno", estado: "failed" }],
          },
          { origem: "evento_1", tipo: "lead.stage_changed", regras: [] },
        ],
      },
    },
  });
  expect(JSON.stringify(r)).not.toContain("ANTIGA");
});
it.each(["outro turno", "outro contato", "outra conversa", "evento humano", "outra empresa"])(
  "isola a cadeia quando a etiqueta pertence a %s",
  async (motivo) => {
    const { dados } = cadeia();
    const tag = dados.event_log![1]!;
    if (motivo === "outro turno") (tag.metadata as Linha).request_id = "antigo";
    if (motivo === "outro contato") tag.entity_id = "outro";
    if (motivo === "outra conversa")
      (dados.job_queue![0]!.payload as Linha).conversation_id = "outra";
    if (motivo === "evento humano") (tag.metadata as Linha).actor_type = "user";
    if (motivo === "outra empresa") tag.organization_id = "outra";
    expect(await consultar()).toMatchObject({
      rotina: { encadeamento: { estado: "sem_evento_encadeado_comprovado" } },
    });
  },
);
it("associa o telefone à entrada somente com origem comprovada e preserva a privacidade do recibo", async () => {
  const { dados } = cadeia();
  const evento = dados.event_log![2]!;
  Object.assign(evento, {
    entity_kind: "contact",
    entity_id: contato,
    event_type: "contact.phone_added",
  });
  Object.assign(evento.payload as Linha, { phone_number: "telefone-privado" });
  dados.automation_rule_runs!.push({
    ...dados.automation_rule_runs![1],
    event_id: "movimento",
    actions_result: [
      {
        type: "send_whatsapp_message",
        status: "failed",
        error: "service_channel_mismatch",
        detail: { body: "texto-privado" },
      },
    ],
  });
  const resposta = await consultar();
  expect(resposta).toMatchObject({
    rotina: {
      encadeamento: {
        eventos: [
          { tipo: "contact.tag_added" },
          {
            tipo: "contact.phone_added",
            regras: [{ acoes: [{ estado: "failed", motivo: "service_channel_mismatch" }] }],
          },
        ],
      },
    },
  });
  expect(JSON.stringify(resposta)).not.toMatch(/telefone-privado|texto-privado/);
  delete (evento.payload as Linha).service_origin;
  expect(JSON.stringify(await consultar())).not.toContain("contact.phone_added");
});

it("oculta o negócio de outro contato, preservando a prova da etiqueta", async () => {
  const { dados } = cadeia();
  dados.crm_leads![0]!.contact_id = "outro";
  const r = await consultar();
  expect(r).toMatchObject({
    rotina: { encadeamento: { eventos: [{ tipo: "contact.tag_added" }] } },
  });
  expect(JSON.stringify(r)).not.toContain("lead.stage_changed");
});
it("preserva apenas o evento de contato quando o gestor não pode consultar negócios", async () => {
  cadeia();
  vi.mocked(requireRole).mockImplementation(
    async (_papel, op) => (op?.resource === "crm_leads" ? { ok: false } : liberado) as never,
  );
  const r = await consultar();
  expect(r).toMatchObject({
    rotina: { encadeamento: { eventos: [{ tipo: "contact.tag_added" }] } },
  });
  expect(tabelas).not.toHaveBeenCalledWith("crm_leads");
});
it("reconhece o evento derivado da mensagem mesmo sem acesso ao turno de IA", async () => {
  const { dados } = cadeia();
  (dados.event_log![2]!.payload as Linha).service_origin = {
    kind: "event",
    organization_id: org,
    contact_id: contato,
    event_id: "evento",
  };
  vi.mocked(requireRole).mockImplementation(
    async (_papel, op) => (op?.resource === "ai_runs" ? { ok: false } : liberado) as never,
  );
  expect(await consultar()).toMatchObject({
    rotina: {
      encadeamento: { eventos: [{ origem: "evento_da_mensagem", tipo: "lead.stage_changed" }] },
    },
  });
  expect(tabelas).not.toHaveBeenCalledWith("job_queue");
});
it("uma falha na fila preserva o diagnóstico das regras diretas", async () => {
  cadeia().falhas.add("job_queue");
  expect(await consultar()).toMatchObject({
    rotina: {
      estado: "execucoes_vinculadas_a_entrada",
      encadeamento: { lacunas: ["leitura_do_turno_indisponivel"] },
    },
  });
});
it("a execução de outro contato não explica a mensagem selecionada", async () => {
  const { dados } = preparar();
  dados.automation_rule_runs![0]!.contact_id = "outro";
  expect(await consultar()).toMatchObject({ rotina: { estado: "evento_sem_execucao_visivel" } });
  expect(tabelas).not.toHaveBeenCalledWith("followup_enrollments");
});
it("a permissão do follow-up é independente da permissão das regras", async () => {
  preparar();
  vi.mocked(requireRole).mockImplementation(
    async (_papel, op) =>
      (op?.resource === "followup_enrollments" ? { ok: false } : liberado) as never,
  );
  expect(await consultar()).toMatchObject({
    rotina: { regras: [{ inicios_de_fluxo: [{ acompanhamento: "acesso_restrito" }] }] },
  });
  expect(tabelas).not.toHaveBeenCalledWith("followup_enrollments");
});
it("não busca eventos de uma conversa pessoal", async () => {
  const { dados } = preparar();
  dados.conversations![0]!.contacts = { is_personal: true, organization_id: org };
  expect(await consultar()).toMatchObject({ estado: "conversa_indisponivel" });
  expect(tabelas).not.toHaveBeenCalledWith("event_log");
});
it.each(["outro", "outra-empresa"])(
  "recusa a regra se a sessão mudou ao verificar o acesso (%s)",
  async (alvo) => {
    preparar();
    vi.mocked(requireRole).mockImplementation(
      async (_papel, op) =>
        (op?.resource === "automation_rules"
          ? {
              ...liberado,
              org: { orgId: alvo === "outra-empresa" ? alvo : org },
              user: { id: alvo === "outro" ? alvo : usuario },
            }
          : liberado) as never,
    );
    expect(await consultar()).toMatchObject({
      execucao: "completed",
      rotina: { estado: "acesso_restrito" },
    });
    expect(tabelas).not.toHaveBeenCalledWith("event_log");
  },
);
it("a restrição às execuções de IA preserva os registros que o operador pode conferir", async () => {
  preparar();
  vi.mocked(requireRole).mockImplementation(
    async (_papel, op) => (op?.resource === "ai_runs" ? { ok: false } : liberado) as never,
  );
  expect(await consultar()).toMatchObject({
    estado: "execucao_com_acesso_restrito",
    rotina: { estado: "execucoes_vinculadas_a_entrada" },
  });
  expect(tabelas).not.toHaveBeenCalledWith("ai_agent_runs");
});
