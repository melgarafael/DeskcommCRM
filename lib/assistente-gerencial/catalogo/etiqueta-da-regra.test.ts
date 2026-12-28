// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { investigar } from "../investigar";
import { conferirEtiqueta, editarEtiqueta, prepararEtiqueta } from "./etiqueta-da-regra";
import { pedidoDeEtiqueta } from "./plano";
import type { ContextoPlano } from "./preparar-plano";
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 3).toString("base64") } }));
vi.mock("@/app/api/v1/automation-rules/[id]/route", () => ({ PATCH: vi.fn() }));
vi.mock("../investigar", () => ({ investigar: vi.fn() }));
const org = randomUUID(),
  user = randomUUID(),
  id = randomUUID(),
  outro = randomUUID(),
  conversa = randomUUID();
const link = "/app/webhooks/automacoes/",
  pedido = { nome: null, somente_com_falha: true, nova_etiqueta: "Qualificado" };
function cena() {
  const r = {
    name: "Avisar equipe",
    updated_at: "2026-12-14T14:00:00Z",
    is_active: false,
    trigger_event: "lead.created",
    trigger_config: {},
    conditions: [{ field: "contact.tags", op: "contains", value: "Entrada" }],
    actions: [{ type: "add_tag", config: { destino: "contato", tags: ["Anterior"] } }],
  };
  let cascata = false;
  const filtros = vi.fn();
  const query = (unico: boolean) => {
    const q = {
      select: () => q,
      eq: (campo: string, v: unknown) => {
        filtros(campo, v);
        return q;
      },
      in: () => q,
      limit: () => query(false),
      maybeSingle: () => query(true),
      throwOnError: async () => ({ data: unico ? r : cascata ? [{ id: outro }] : [] }),
    };
    return q;
  };
  const c = {
    org,
    usuario: user,
    requestId: randomUUID(),
    db: { from: () => query(false) },
  } as unknown as ContextoPlano;
  const propor = async () => {
    const p = (await prepararEtiqueta(c, "/app/inbox", conversa, [outro, id], pedido)).dados
      .passos[0]!;
    if (p.tipo !== "etiqueta_da_regra") throw Error("passo");
    return p;
  };
  return {
    r,
    c,
    filtros,
    propor,
    ativarCascata: () => {
      cascata = true;
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: user },
    org: { orgId: org },
  } as never);
  vi.mocked(investigar).mockImplementation(async (c) => {
    c.referencia({ nome: "Outra", href: link + outro });
    c.referencia({ nome: "Avisar equipe", href: link + id, estado: "Execução sem sucesso" });
    return { estado: "ok" };
  });
  vi.mocked(PATCH).mockResolvedValue(new Response());
});
it("revisa a regra que falhou e escreve exclusivamente a ação com a versão conferida", async () => {
  const { c, r, propor, filtros } = cena();
  const p = await propor();
  expect(p).toMatchObject({
    id,
    nome: r.name,
    ativa: false,
    antes: "Anterior",
    depois: "Qualificado",
    entrada: "Entrada",
  });
  expect(PATCH).not.toHaveBeenCalled();
  await editarEtiqueta(c, p, "http://localhost", async () => {});
  const [req, ctx] = vi.mocked(PATCH).mock.calls[0]!;
  expect(await req.json()).toEqual({
    actions: [{ type: "add_tag", config: { destino: "contato", tags: ["Qualificado"] } }],
  });
  expect(ctx.revisao).toEqual({ empresa: org, usuario: user, versao: r.updated_at, ativa: false });
  await expect(conferirEtiqueta(c, p)).rejects.toThrow("mudaram");
  r.actions[0]!.config.tags = ["Qualificado"];
  r.updated_at = "2026-12-14T14:01:00Z";
  expect(await conferirEtiqueta(c, p)).toEqual({ id, versao: r.updated_at });
  expect(filtros).toHaveBeenCalledWith("organization_id", org);
});
it("pede identificação quando há ambiguidade e descarta uma referência sem vínculo atual", async () => {
  const { c } = cena();
  await expect(
    prepararEtiqueta(c, "/app/inbox", conversa, [id, outro], {
      ...pedido,
      somente_com_falha: false,
    }),
  ).rejects.toThrow("Informe o nome");
  await expect(prepararEtiqueta(c, "/app/inbox", conversa, [randomUUID()], pedido)).rejects.toThrow(
    "Informe o nome",
  );
  await expect(
    prepararEtiqueta(c, "/app/inbox", conversa, [id], { ...pedido, somente_com_falha: false }),
  ).rejects.toThrow("Informe o nome");
  await expect(prepararEtiqueta(c, link + outro, null, [], pedido)).rejects.toThrow(
    "Informe o nome",
  );
  expect(PATCH).not.toHaveBeenCalled();
});
it("bloqueia cópia antiga, sessão sem acesso e mudança entre a revisão e a gravação", async () => {
  const { c, r, propor } = cena(),
    p = await propor();
  vi.mocked(PATCH).mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(editarEtiqueta(c, p, "http://localhost", async () => {})).rejects.toThrow("mudaram");
  r.is_active = true;
  await expect(editarEtiqueta(c, p, "http://localhost", async () => {})).rejects.toThrow("mudaram");
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  await expect(conferirEtiqueta(c, p)).rejects.toThrow("permissão");
  expect(PATCH).toHaveBeenCalledTimes(1);
});
it("repete a conferência de efeitos encadeados antes de editar uma regra ativa", async () => {
  const { c, r, propor, ativarCascata } = cena();
  r.is_active = true;
  const p = await propor();
  ativarCascata();
  await expect(editarEtiqueta(c, p, "http://localhost", async () => {})).rejects.toThrow(
    "outra rotina",
  );
  expect(PATCH).not.toHaveBeenCalled();
});
it("valida a etiqueta nativa e preserva configurações fora do perfil", async () => {
  const { c, r } = cena();
  for (const tag of ["A".repeat(61), "{{variavel}}", " "])
    expect(pedidoDeEtiqueta.safeParse({ ...pedido, nova_etiqueta: tag }).success).toBe(false);
  await expect(
    prepararEtiqueta(c, link + id, null, [], { ...pedido, nova_etiqueta: "Entrada" }),
  ).rejects.toThrow("filtro já exige");
  r.actions.push(r.actions[0]!);
  await expect(prepararEtiqueta(c, link + id, null, [], pedido)).rejects.toThrow("uma ação");
  expect(PATCH).not.toHaveBeenCalled();
});
