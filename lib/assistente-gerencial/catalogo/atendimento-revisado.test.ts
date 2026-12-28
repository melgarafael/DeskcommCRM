import { randomUUID } from "node:crypto";
import { it, vi, expect, beforeEach } from "vitest";
import { alterarAvisos, prepararAviso } from "./avisos-do-aparelho";
import {
  consultarAtendimento,
  prepararAtendimento,
  revisarAtendimento,
  conferirAtendimento,
  gravarAtendimento,
} from "./atendimento-revisado";
import { pedidosDeOperacao } from "./operacao-revisada-schema";
import type { ContextoPlano } from "./preparar-plano";
import { mensagemDoAparelhoIgnorada } from "@/lib/channels/mensagens-do-aparelho-ignoradas";
const m = vi.hoisted(() => ({
  post: vi.fn(),
  patch: vi.fn(),
  auditoria: vi.fn(),
  suporte: vi.fn(),
  antes: vi.fn(),
}));
vi.mock("@/app/api/v1/message-templates/route", () => ({ POST: m.post }));
vi.mock("@/app/api/v1/message-templates/[id]/route", () => ({ PATCH: m.patch }));
vi.mock("../recibo-do-operador", () => ({ reciboDaOperacao: m.auditoria }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.suporte }));
vi.mock("./preparar-plano", () => ({
  Impedimento: class extends Error {},
  mudou: "mudou",
  acesso: async () => {},
  termo: (x: string) => x,
}));
const aviso = {
  acao: "incluir_excecao" as const,
  trecho: "Seu protocolo foi aberto.",
  canal: "Loja",
};
const excecao = { texto: "Horário de atendimento:", modo: "contem" as const };
const original = {
  id: randomUUID(),
  title: "Receber",
  body: "Bom dia",
  shortcut: "oi",
  mostrar_na_barra: true,
  updated_at: "v1",
  midias: [],
};
let dados = [original];
const condicoes = vi.fn();
function from() {
  const q = {
    select: () => q,
    eq: (k: string, v: string) => {
      condicoes(k, v);
      return q;
    },
    is: (k: string, v: null) => {
      condicoes(k, v);
      return q;
    },
    ilike: () => q,
    order: () => q,
    limit: () => q,
    throwOnError: async () => ({ data: dados }),
  };
  return q;
}
const c = { org: randomUUID(), usuario: randomUUID(), db: { from } } as unknown as ContextoPlano;
const consulta = {
  fonte: "respostas_rapidas" as const,
  titulo: "Receber",
  escopo: "equipe" as const,
};
const editar = {
  acao: "editar_resposta" as const,
  titulo: "Receber",
  escopo: "equipe" as const,
  texto: "Bem-vinda",
  barra: null,
};
beforeEach(() => {
  vi.clearAllMocks();
  dados = [original];
  m.suporte.mockResolvedValue(null);
  m.patch.mockResolvedValue({ ok: true });
});
it("não envia o corpo na listagem e separa a equipe das respostas pessoais", async () => {
  const refs = new Map();
  const r = await consultarAtendimento(c, { ...consulta, titulo: null, escopo: "pessoal" }, refs);
  expect(condicoes).toHaveBeenCalledWith("organization_id", c.org);
  expect(condicoes).toHaveBeenCalledWith("owner_user_id", c.usuario);
  expect(JSON.stringify(r)).not.toContain(original.body);
  expect(refs.size).toBe(0);
  await consultarAtendimento(c, consulta, refs);
  expect(condicoes).toHaveBeenCalledWith("owner_user_id", null);
  await expect(prepararAtendimento(c, { ...editar, escopo: "pessoal" }, refs, "")).rejects.toThrow(
    /Consulte/,
  );
});
it("preserva atalho e barra e só confere com o resultado e o recibo do mesmo alvo", async () => {
  const refs = new Map();
  await consultarAtendimento(c, consulta, refs);
  const p = await prepararAtendimento(c, editar, refs, "");
  await gravarAtendimento(c, p, m.antes);
  expect(m.antes).toHaveBeenCalledTimes(1);
  const req = m.patch.mock.calls[0]?.[0];
  expect(req.revisao).toMatchObject({
    id: original.id,
    usuario: c.usuario,
    org: c.org,
    versao: "v1",
  });
  expect(await req.json()).toEqual({
    title: "Receber",
    body: "Bem-vinda",
    shortcut: "oi",
    mostrar_na_barra: true,
  });
  await expect(conferirAtendimento(c, p)).rejects.toThrow("mudou");
  expect(m.auditoria).not.toHaveBeenCalled();
  dados = [{ ...original, body: "Bem-vinda", updated_at: "v2" }];
  await conferirAtendimento(c, p);
  expect(m.auditoria).toHaveBeenCalledWith(
    c,
    p.operacao,
    "message_template",
    "template.updated",
    original.id,
  );
  await expect(revisarAtendimento(c, p)).rejects.toThrow("mudou");
});
it("recusa duplicidade, suporte de leitura e versão concorrente antes da escrita", async () => {
  const refs = new Map();
  await consultarAtendimento(c, consulta, refs);
  const p = await prepararAtendimento(c, editar, refs, "");
  m.suporte.mockResolvedValueOnce({});
  await expect(gravarAtendimento(c, p, m.antes)).rejects.toThrow(/permissão/);
  dados = [{ ...original, updated_at: "v2" }];
  await expect(gravarAtendimento(c, p, m.antes)).rejects.toThrow("mudou");
  dados = [original, original];
  await expect(consultarAtendimento(c, consulta, refs)).rejects.toThrow(/mesmo título/);
  expect(m.antes).not.toHaveBeenCalled();
  expect(m.patch).not.toHaveBeenCalled();
});
it("recusa avisos inventados ou sem consulta, sem tocar na conexão", async () => {
  await expect(prepararAviso(c, { ...aviso, trecho: "a" }, new Map(), "não pause")).rejects.toThrow(
    /aspas/,
  );
  await expect(prepararAviso(c, aviso, new Map(), "Pare de pausar")).rejects.toThrow(/exato/);
  await expect(prepararAviso(c, aviso, new Map(), aviso.trecho)).rejects.toThrow(/primeiro/);
});
it("preserva outras regras e usa a mesma normalização do aparelho na ida e na volta", () => {
  const lista = alterarAvisos([excecao], aviso);
  expect(mensagemDoAparelhoIgnorada(lista, "SEU   PROTOCOLO foi aberto. Obrigado")).toBe(true);
  expect(mensagemDoAparelhoIgnorada(lista, "Vou atender")).toBe(false);
  expect(() => alterarAvisos(lista, aviso)).toThrow(/coberto/);
  expect(
    alterarAvisos(lista, { ...aviso, acao: "remover_excecao", trecho: aviso.trecho.toUpperCase() }),
  ).toEqual([excecao]);
  expect(() =>
    alterarAvisos(
      Array.from({ length: 20 }, (_, i) => ({ ...excecao, texto: "Registro " + i })),
      aviso,
    ),
  ).toThrow(/20/);
});
it("não aceita ID, troca de público, metadados ou mídia no pedido", () => {
  for (const acao of [
    { ...aviso, metadata: {} },
    { ...editar, id: randomUUID() },
    { ...editar, midias: [] },
    { ...editar, novo_escopo: "pessoal" },
  ])
    expect(pedidosDeOperacao.safeParse({ acoes: [acao] }).success).toBe(false);
});
