import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const chamadas = vi.hoisted((): Array<[string, Record<string, unknown>]> => []);
const acerto = vi.hoisted(() => ({ falha: false }));
const aviso = vi.hoisted(() => ({ falha: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", async () => {
  const { bancoDoNucleo } = await import("../support/trabalhadores-nucleo");
  const { pool } = await import("./trabalhadores-apoio");
  const banco = bancoDoNucleo(pool);
  const comRegistro = new Proxy(banco, {
    get: (alvo, nome) =>
      nome === "rpc" ? (funcao: string, args: Record<string, unknown>) => {
        chamadas.push([funcao, args]);
        return aviso.falha && args.p_tipo === "aviso" ? Promise.resolve({ data: null, error: { message: "banco fora, fictício" } }) : alvo.rpc(funcao, args);
      } : Reflect.get(alvo, nome),
  });
  return { createAdminClient: () => comRegistro };
});
vi.mock("@/lib/agent-engine/db/request-pool", async () => {
  const { pool } = await import("./trabalhadores-apoio");
  const semAcerto = new Proxy(pool, {
    get: (alvo, nome) =>
      nome === "connect" ? async () => { throw new Error("banco fora, fictício"); } : (Reflect.get(alvo, nome) as (...a: unknown[]) => unknown).bind(alvo),
  });
  return { getRequestPool: () => (acerto.falha ? semAcerto : pool) };
});
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/ai/credentials", async (original) => ({
  ...(await original<typeof import("@/lib/ai/credentials")>()),
  loadCredential: async (_id: string, org: string) => ({ apiKey: `chave-ficticia-${org}`, provider: "anthropic", label: "Teste", baseUrl: null }),
}));

import * as rEncerrar from "@/app/api/v1/trabalhadores/executor/encerrar/route";
import * as rEstado from "@/app/api/v1/trabalhadores/executor/estado/route";
import * as rContagem from "@/app/api/v1/trabalhadores/executor/modelo/anthropic/v1/messages/count_tokens/route";
import * as rMensagens from "@/app/api/v1/trabalhadores/executor/modelo/anthropic/v1/messages/route";
import * as rRespostas from "@/app/api/v1/trabalhadores/executor/modelo/openai/v1/responses/route";
import * as rReivindicar from "@/app/api/v1/trabalhadores/executor/reivindicar/route";
import * as rSinal from "@/app/api/v1/trabalhadores/executor/sinal/route";
import { env } from "@/lib/env";
import { esquecerMemoDosModulos } from "@/lib/instalacao/modulos";
import { allTools } from "@/lib/mcp/tools";
import type { TrabalhoDoExecutor } from "@/lib/trabalhadores/contratos";
import { avancarEnsaios, TETOS_DO_ENSAIO, type MotorDoEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { AVISO_DO_PEDIDO_DELEGADO } from "@/lib/trabalhadores/ferramentas/saida";
import { detalheDaTarefa } from "@/lib/trabalhadores/tarefas";
import { emitirTokenDaExecucao } from "@/lib/trabalhadores/token";

import { agenteNoAr } from "../support/propostas-pg";
import { bancoDoNucleo, pedido } from "../support/trabalhadores-nucleo";
import { abrirEmpresa, criar, entregar, execucoes, instalar, ligarConta, membro, mudar, pessoa, pool, tarefa, valor, type Empresa } from "./trabalhadores-apoio";

const SEGREDO = "segredo-ficticio-".repeat(3);
const certo = { authorization: `Bearer ${SEGREDO}`, "x-trabalhadores-protocolo": "1" };
type Rota = { POST: (req: Request) => Promise<Response> };
const ROTAS: Array<[string, Rota]> = [
  ["estado", rEstado], ["reivindicar", rReivindicar], ["sinal", rSinal], ["encerrar", rEncerrar],
  ["modelo/anthropic/v1/messages", rMensagens], ["modelo/anthropic/v1/messages/count_tokens", rContagem], ["modelo/openai/v1/responses", rRespostas],
];
async function chamar(rota: Rota, corpo: unknown, cabecalhos: Record<string, string> = certo) {
  const r = await rota.POST(pedido("POST", "executor", corpo, cabecalhos));
  const texto = await r.text();
  const lido = (texto.startsWith("{") ? JSON.parse(texto) : {}) as { data?: unknown; error?: { code: string } };
  return { status: r.status, dados: lido.data as never, codigo: lido.error?.code, texto };
}
const pedirTrabalho = async (programa = "simulado", modalidade = "simulada"): Promise<TrabalhoDoExecutor | null> => {
  const r = await chamar(rReivindicar, { programa, modalidade });
  expect(r.status, r.texto).toBe(200);
  return (r.dados as { trabalho: TrabalhoDoExecutor | null }).trabalho;
};
const posseDe = (t: TrabalhoDoExecutor) => ({ execucao_id: t.execucao_id, posse_id: t.posse_id });
const configurar = (org: string, chave: string, v: number) =>
  pool.query(`update public.organizations set settings = jsonb_set(settings, array['trabalhadores', $2::text], $3::text::jsonb) where id = $1`, [org, chave, String(v)]);

const buscar = vi.fn<typeof fetch>();
let e: Empresa;

beforeAll(async () => {
  await instalar();
  Object.assign(env, { TRABALHADORES_SECRET: SEGREDO });
});
afterAll(async () => pool.end());
beforeEach(async () => {
  esquecerMemoDosModulos();
  chamadas.length = 0;
  vi.unstubAllGlobals();
  buscar.mockReset();
  vi.stubGlobal("fetch", buscar);
  await pool.query("delete from public.trabalhadores_tarefas");
  await pool.query("delete from public.trabalhadores_contas");
  e = await abrirEmpresa();
});

describe("a porta do executor", () => {
  it.each(ROTAS)("%s: segredo errado, ausente ou de outro tamanho não entra", async (_n, rota) => {
    for (const authorization of ["", "Bearer ", `Bearer ${SEGREDO}x`, `Bearer ${"x".repeat(SEGREDO.length)}`, SEGREDO]) {
      const r = await chamar(rota, {}, { ...certo, authorization });
      expect([r.status, r.codigo]).toEqual([401, "unauthenticated"]);
    }
  });
  it.each(ROTAS)("%s: sem segredo configurado, ou com um curto, a rota não existe", async (_n, rota) => {
    for (const curto of ["", "curto"]) {
      Object.assign(env, { TRABALHADORES_SECRET: curto });
      const r = await chamar(rota, {}, { ...certo, authorization: `Bearer ${curto}` });
      Object.assign(env, { TRABALHADORES_SECRET: SEGREDO });
      expect(r.status).toBe(404);
    }
  });
  it.each(ROTAS)("%s: outro protocolo é recusado", async (_n, rota) => {
    expect((await chamar(rota, {}, { ...certo, "x-trabalhadores-protocolo": "2" })).status).toBe(426);
  });
  it.each(ROTAS)("%s: sem o módulo na instalação, a rota não existe", async (_n, rota) => {
    const estado = (de: string, para: string) =>
      pool.query("update public.modulos_instalados set estado = $2 where modulo = 'trabalhadores' and estado = $1 returning 1", [de, para]);
    expect((await estado("ativo", "suspenso")).rowCount).toBe(1);
    try {
      expect((await chamar(rota, {})).status).toBe(404);
    } finally {
      await estado("suspenso", "ativo");
    }
  });
  it("corpo fora do contrato é recusado", async () => {
    expect((await chamar(rReivindicar, { programa: "outro", modalidade: "conta" })).status).toBe(422);
  });
});

describe("uma execução", () => {
  it("pedido delegado por outro trabalhador chega com o aviso já na primeira mensagem", async () => {
    const mae = await criar(e);
    const t = (await pedirTrabalho())!;
    expect(t.pedido).not.toContain(AVISO_DO_PEDIDO_DELEGADO);
    await criar(e, { tarefa_mae_id: mae, execucao_mae_id: t.execucao_id, origem: "trabalhador", origem_id: t.execucao_id, pedido: "Parte fictícia" });
    await chamar(rEncerrar, { ...posseDe(t), motivo: null });
    const filha = (await pedirTrabalho())!;
    expect(filha.pedido).toContain("Parte fictícia");
    expect(filha.pedido.indexOf(AVISO_DO_PEDIDO_DELEGADO)).toBe(0);
  });
  it("a causa da falha chega à tarefa em código, e nada fora da lista é guardado", async () => {
    const falhar = async (aviso: object, antes?: (t: TrabalhoDoExecutor, id: string) => Promise<unknown>) => {
      const id = await criar(e);
      const t = (await pedirTrabalho())!;
      await antes?.(t, id);
      expect((await chamar(rEncerrar, { ...posseDe(t), motivo: "erro_do_programa", ...aviso })).status).toBe(200);
      const d = await detalheDaTarefa(bancoDoNucleo(pool), e.org, id, { papelDeAdmin: true, porToken: false });
      const avisos = await valor("select coalesce(jsonb_agg(dados), '[]') from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'aviso'", [id]);
      return [d.motivo, d.execucoes.at(-1)!.causa, avisos];
    };
    expect(await falhar({ causa: "fechou_sozinho", numero: 137 })).toEqual([
      "erro_do_programa", { codigo: "fechou_sozinho", numero: 137 }, [{ motivo: "fechou_sozinho", numero: 137 }],
    ]);
    expect(await falhar({ causa: "faltou_memoria", numero: null })).toEqual(["erro_do_programa", { codigo: "faltou_memoria", numero: null }, [{ motivo: "faltou_memoria" }]]);
    for (const aviso of [{}, { causa: "a cliente Maria reclamou", numero: 1 }, { causa: "codigo_do_futuro" }]) {
      expect(await falhar(aviso)).toEqual(["erro_do_programa", null, []]);
    }
    // A causa só explica o motivo genérico, e quem entregou não falhou.
    expect(
      await falhar({ causa: "fechou_sozinho", numero: 137 }, (t) =>
        pool.query("update public.trabalhadores_execucoes set prazo_em = now() - interval '1 second' where id = $1", [t.execucao_id])),
    ).toEqual(["prazo_esgotado", null, []]);
    expect(await falhar({ motivo: "login_vencido", causa: "erro_declarado" })).toEqual(["login_vencido", null, []]);
    expect((await falhar({ causa: "fechou_sozinho", numero: 1 }, (t, id) => entregar({ ...t, organization_id: e.org, tarefa_id: id } as never))).slice(1)).toEqual([null, []]);
  });
  it("encerramento repetido guarda a causa uma vez, e a que não pôde ser guardada não segura a resposta", async () => {
    const id = await criar(e);
    const fim = { ...posseDe((await pedirTrabalho())!), motivo: "erro_do_programa", causa: "fechou_sozinho", numero: 137 };
    const avisos = () => valor("select count(*)::int from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'aviso'", [id]);
    const encerrar = async () => {
      const r = await chamar(rEncerrar, fim);
      return [r.status, r.dados, await avisos()];
    };
    aviso.falha = true;
    try {
      expect(await encerrar()).toEqual([200, { situacao: "falhou" }, 0]);
    } finally {
      aviso.falha = false;
    }
    // A resposta se perdeu e o porteiro repete: a primeira repetição ainda guarda a causa, e as outras não a dobram.
    expect(await encerrar()).toEqual([200, { situacao: "falhou" }, 1]);
    expect(await encerrar()).toEqual([200, { situacao: "falhou" }, 1]);
  });
  it("a segunda tentativa sem causa não mostra a da primeira", async () => {
    const id = await criar(e);
    await chamar(rEncerrar, { ...posseDe((await pedirTrabalho())!), motivo: "erro_do_programa", causa: "faltou_memoria" });
    await mudar(e, id, "retomar");
    await chamar(rEncerrar, { ...posseDe((await pedirTrabalho())!), motivo: "erro_do_programa" });
    const d = await detalheDaTarefa(bancoDoNucleo(pool), e.org, id, { papelDeAdmin: true, porToken: false });
    expect(d.execucoes.map((x) => x.causa?.codigo ?? null)).toEqual(["faltou_memoria", null]);
  });
  it("recebe o trabalho completo, com acesso só dela, e termina", async () => {
    const id = await criar(e, { criterio: "Três motivos com prova" });
    const t = (await pedirTrabalho())!;
    expect(t).toMatchObject({ protocolo: 1, programa: "simulado", modalidade: "simulada", tentativa: 1, ponto: null });
    expect(t.instrucoes).toContain("Você nunca fala com cliente");
    expect(t.pedido).toContain("Três motivos com prova");
    expect(t.ferramentas).toContain("trabalho_concluir");
    expect(t.ferramentas).not.toContain("trabalho_propor");
    expect(await valor("select count(*) from public.api_tokens where organization_id = $1 and revoked_at is null", [e.org])).toBe(1);
    expect((await chamar(rSinal, posseDe(t))).dados).toEqual({ ordem: "continue" });
    expect((await chamar(rEncerrar, { ...posseDe(t), motivo: "erro_do_programa" })).dados).toEqual({ situacao: "falhou" });
    expect(await tarefa(id)).toBe("falhou/erro_do_programa");
    expect(await valor("select count(*) from public.api_tokens where organization_id = $1 and revoked_at is null", [e.org])).toBe(0);
    expect(await pedirTrabalho()).toBeNull();
  });

  it("posse trocada não sinaliza, não encerra e não gasta", async () => {
    const id = await criar(e);
    const t = (await pedirTrabalho())!;
    const falsa = { execucao_id: t.execucao_id, posse_id: randomUUID() };
    expect((await chamar(rSinal, { ...falsa, uso: { entrada: 9 } })).dados).toEqual({ ordem: "pare" });
    expect((await chamar(rEncerrar, { ...falsa, motivo: null })).dados).toEqual({ situacao: "posse_perdida" });
    expect(await execucoes(id)).toEqual(["rodando"]);
    expect(await valor("select entrada from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe(0);
  });

  it("com a conta da pessoa, o custo que o programa estima não vira gasto", async () => {
    await pool.query("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'conta', conta_id = $2 where id = $1", [
      e.trabalhador, await conta(e, e.autor, "conta"),
    ]);
    await criar(e);
    const t = (await pedirTrabalho("claude_code", "conta"))!;
    await chamar(rSinal, { ...posseDe(t), uso: { entrada: 10, saida: 5, custo_microdolares: 900 } });
    expect(await valor("select concat_ws('/', entrada, saida, custo_microdolares) from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe("10/5");
  });

  it("login de uma pessoa não trabalha no pedido de outra", async () => {
    const colega = await membro(e.org);
    await pool.query("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'conta', conta_id = $2 where id = $1", [
      e.trabalhador, await conta(e, colega, "conta"),
    ]);
    const id = await criar(e).catch(() => null);
    expect(await pedirTrabalho("claude_code", "conta")).toBeNull();
    if (id) expect(await execucoes(id)).not.toContain("rodando");
  });

  it("limite do dia: a última que cabe roda, a seguinte espera na fila", async () => {
    await configurar(e.org, "execucoes_por_dia", 1);
    await criar(e);
    const segunda = await criar(e, { trabalhador_id: await valor("select id from public.trabalhadores_equipe where organization_id = $1", [e.org]) });
    const t = (await pedirTrabalho())!;
    expect(t).not.toBeNull();
    await chamar(rEncerrar, { ...posseDe(t), motivo: "erro_do_programa" });
    expect(await pedirTrabalho()).toBeNull();
    expect(await tarefa(segunda)).toBe("na_fila/limite_do_dia");
  });

  it("limite de uma empresa não prende a vaga da outra", async () => {
    await configurar(e.org, "execucoes_por_dia", 1);
    await criar(e);
    await chamar(rEncerrar, { ...posseDe((await pedirTrabalho())!), motivo: "erro_do_programa" });
    const outra = await abrirEmpresa();
    await criar(outra);
    await chamar(rEncerrar, { ...posseDe((await pedirTrabalho())!), motivo: "erro_do_programa" });
    const parada = await criar(e);
    const dela = await criar(outra);
    await pedirTrabalho();
    expect(await execucoes(dela)).toEqual(["rodando"]);
    expect(await tarefa(parada)).toBe("na_fila/limite_do_dia");
  });

  it("cliente esperando resposta passa na frente, e a tarefa diz por quê", async () => {
    const id = await criar(e);
    const { contato } = await pessoa(e.org);
    const atrasado = (minutos: number, kind = "inbound_turn") =>
      pool.query("insert into public.job_queue (organization_id, contact_id, kind, run_after) values ($1, $2, $3, now() - make_interval(mins => $4))", [e.org, contato, kind, minutos]);
    await atrasado(5);
    expect(await pedirTrabalho()).toBeNull();
    expect(await tarefa(id)).toBe("na_fila/atendimento_primeiro");
    // O que acabou de chegar, o que está parado por outro defeito e o retorno agendado não seguram.
    await pool.query("delete from public.job_queue where organization_id = $1", [e.org]);
    await atrasado(0);
    await atrasado(120);
    await atrasado(5, "followup_turn");
    expect(await pedirTrabalho()).not.toBeNull();
    await pool.query("delete from public.job_queue where organization_id = $1", [e.org]);
  });

  it("sem acesso livre na empresa, encerra dizendo isso e não deixa acesso sobrando", async () => {
    await pool.query(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash, scopes)
       select $1, $2, 'Integração fictícia', 'dsk_' || left(md5(random()::text), 12), sha256(gen_random_uuid()::text::bytea), '[]' from generate_series(1, 50)`,
      [e.org, e.autor],
    );
    const id = await criar(e);
    expect(await pedirTrabalho()).toBeNull();
    expect(chamadas.filter(([f]) => f === "fn_trabalhadores_encerrar").map(([, a]) => a.p_motivo)).toEqual(["teto_de_acessos"]);
    expect(await tarefa(id)).toMatch(/^falhou\//);
  });

  it("o acesso leva o menor papel: o administrador que retoma a tarefa de um gerente não o aumenta", async () => {
    const relatorio = allTools.find((f) => f.name === "crm_count_leads")!;
    const exigia = relatorio.requiresRole;
    const papeis = async () => {
      const t = (await pedirTrabalho())!;
      expect(t.ferramentas).toContain(relatorio.name);
      const papel = await valor(
        "select x from public.trabalhadores_execucoes e join public.api_tokens k on k.id = e.api_token_id, jsonb_array_elements_text(to_jsonb(k.scopes)) x where e.id = $1 and x like 'role:%'",
        [t.execucao_id]);
      const autor = await valor("select autor from public.trabalhadores_execucoes where id = $1", [t.execucao_id]);
      await chamar(rEncerrar, { ...posseDe(t), motivo: "executor_caiu" });
      return [papel, autor];
    };
    const admin = await membro(e.org, "admin");
    try {
      // Uma leitura que peça administrador, para o papel do acesso fazer diferença.
      relatorio.requiresRole = "admin";
      const id = await criar(e);
      await mudar(e, id, "pausar");
      await mudar({ ...e, autor: admin }, id, "retomar");
      expect(await papeis()).toEqual(["role:manager", admin]);
      await pool.query("delete from public.trabalhadores_tarefas");
      await criar({ ...e, autor: admin });
      expect(await papeis()).toEqual(["role:admin", admin]);
    } finally {
      relatorio.requiresRole = exigia;
    }
  });

  it("quem perdeu a posse não fica com acesso", async () => {
    await criar(e);
    const t = (await pedirTrabalho())!;
    await pool.query("update public.trabalhadores_execucoes set api_token_id = null where id = $1", [t.execucao_id]);
    const antes = await valor("select count(*) from public.api_tokens where organization_id = $1 and revoked_at is null", [e.org]);
    await expect(
      emitirTokenDaExecucao(bancoDoNucleo(pool) as never, {
        orgId: e.org, execucaoId: t.execucao_id, posseId: randomUUID(), autor: e.autor, papel: "manager", prazoEm: t.prazo_em, funcoes: ["analista"], autonomia: 2,
        ferramentas: ["trabalho_concluir"],
      }),
    ).rejects.toMatchObject({ codigo: "execucao_encerrada" });
    expect(await valor("select count(*) from public.api_tokens where organization_id = $1 and revoked_at is null", [e.org])).toBe(antes);
  });
});

async function conta(em: Empresa, titular: string, modalidade: "conta" | "chave"): Promise<string> {
  if (modalidade === "conta") return ligarConta({ org: em.org, autor: titular });
  return valor(
    `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao, credential_id)
     values ($1, $2, 'claude_code', 'chave', 'conectada', $3) returning id`,
    [em.org, titular, await chave(em)],
  );
}
const chave = (em: Empresa): Promise<string> =>
  valor(
    `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at, created_by)
     values ($1, 'anthropic', 'Chave fictícia', '\\x00', '\\x00', '\\x00', '0000', now(), $2) returning id`,
    [em.org, em.autor],
  );

describe("repasse de modelo por chave", () => {
  const MENSAGEM = { model: "o-que-o-programa-quiser", max_tokens: 10, messages: [{ role: "user", content: "oi" }], stream: true };
  const eventosDe = (entrada: number, saida: number) =>
    [
      `event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":${entrada},"output_tokens":1}}}\n\n`,
      `event: message_delta\ndata: {"type":"message_delta","delta":{},"usage":{"output_tokens":${saida}}}\n\n`,
      `event: message_stop\ndata: {"type":"message_stop"}\n\n`,
    ].join("");
  const responder = (corpo: string, status = 200, extra: Record<string, string> = {}) =>
    buscar.mockImplementation(async () => new Response(corpo, { status, headers: { "content-type": "text/event-stream", ...extra } }));
  let t: TrabalhoDoExecutor;
  let id: string;
  const da = (x: TrabalhoDoExecutor, posse = x.posse_id) => ({ ...certo, "x-execucao": x.execucao_id, "x-posse": posse });

  beforeEach(async () => {
    await pool.query("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'chave', modelo = null, conta_id = $2 where id = $1", [
      e.trabalhador, await conta(e, e.autor, "chave"),
    ]);
    id = await criar(e, { verba_centavos: 50 });
    t = (await pedirTrabalho("claude_code", "chave"))!;
    expect(t.modelo).toBe("claude-sonnet-5-6");
  });

  it("destino, modelo e chave são do servidor; o consumo entra na conta", async () => {
    responder(eventosDe(1000, 200), 200, { "x-request-id": "req-1", "set-cookie": "a=b" });
    const r = await rMensagens.POST(pedido("POST", "x?beta=true", { ...MENSAGEM, service_tier: "priority" }, {
      ...da(t), "anthropic-beta": "claude-code-20250219,files-api-2025-04-14", cookie: "x=1", "x-api-key": "do-programa",
    }));
    expect(await r.text()).toBe(eventosDe(1000, 200));
    expect([r.status, r.headers.get("x-request-id"), r.headers.get("set-cookie")]).toEqual([200, "req-1", null]);
    const [url, opcoes] = buscar.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(JSON.parse(opcoes!.body as string)).toEqual({ ...MENSAGEM, model: "claude-sonnet-5-6" });
    expect(Object.fromEntries(opcoes!.headers as Headers)).toEqual({
      "content-type": "application/json", "x-api-key": `chave-ficticia-${e.org}`, "anthropic-beta": "claude-code-20250219",
    });
    // 1000 × US$ 2 + 200 × US$ 10 por milhão = US$ 0,004
    expect(await valor("select concat_ws('/', entrada, saida, custo_microdolares) from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe("1000/200/4000");
  });

  const gasto = () => valor<number>("select coalesce(custo_microdolares, 0) from public.trabalhadores_execucoes where id = $1", [t.execucao_id]);
  /** Fornecedor que gasta tudo que foi autorizado, e diz quantas chamadas teve abertas ao mesmo tempo. */
  function gastador() {
    const visto = { juntas: 0, abertas: 0, autorizados: [] as number[] };
    buscar.mockImplementation(async (_url, opcoes) => {
      visto.abertas += 1;
      visto.juntas = Math.max(visto.juntas, visto.abertas);
      const { max_tokens } = JSON.parse(opcoes!.body as string) as { max_tokens: number };
      visto.autorizados.push(max_tokens);
      await new Promise((r) => setTimeout(r, 20));
      visto.abertas -= 1;
      return new Response(eventosDe(500, max_tokens), { headers: { "content-type": "text/event-stream" } });
    });
    return visto;
  }

  it("a verba limita cada resposta, e a soma nunca passa dela", async () => {
    const visto = gastador();
    expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t))).status).toBe(200); // US$ 0,64, com US$ 0,50 de verba
    expect(visto.autorizados[0]).toBeLessThan(50_000);
    expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t))).status).toBe(403);
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(await gasto()).toBeGreaterThan(450_000);
    expect(await gasto()).toBeLessThanOrEqual(500_000);
    expect((await chamar(rSinal, posseDe(t))).dados).toEqual({ ordem: "pare" });
    await chamar(rEncerrar, { ...posseDe(t), motivo: "sem_permissao" });
    expect(await execucoes(id)).toEqual(["falhou/limite_de_verba"]);
  });

  it("cinco chamadas ao mesmo tempo saem uma por vez, dentro da verba", async () => {
    const visto = gastador();
    const respostas = await Promise.all(Array.from({ length: 5 }, () => chamar(rMensagens, { ...MENSAGEM, max_tokens: 20_000 }, da(t))));
    expect(visto.juntas).toBe(1);
    expect(respostas.map((r) => r.status).sort()).toEqual([200, 200, 200, 403, 403]);
    expect(await gasto()).toBeGreaterThan(450_000);
    expect(await gasto()).toBeLessThanOrEqual(500_000);
  });

  it("o teto do mês da empresa também limita", async () => {
    await pool.query("update public.trabalhadores_equipe set custo_por_execucao_centavos = 2000 where id = $1", [e.trabalhador]);
    await pool.query("update public.trabalhadores_tarefas set verba_centavos = 2000 where id = $1", [id]);
    await configurar(e.org, "custo_por_mes_centavos", 100);
    gastador();
    const uma = () => chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t));
    expect([(await uma()).status, (await uma()).status, (await uma()).status]).toEqual([200, 200, 403]);
    expect(await gasto()).toBeLessThanOrEqual(1_000_000);
    expect(await execucoes(id)).toEqual(["parando/limite_do_mes"]);
  });

  it("o teto do mês do trabalhador também limita, somando o que ele já fez", async () => {
    await pool.query("update public.trabalhadores_equipe set custo_por_mes_centavos = 100 where id = $1", [e.trabalhador]);
    const outra = await criar(e, { verba_centavos: 200 });
    await pool.query(
      "update public.trabalhadores_execucoes set situacao = 'falhou', modalidade = 'chave', iniciada_em = now(), terminada_em = now(), custo_microdolares = 900000 where tarefa_id = $1",
      [outra],
    );
    gastador();
    expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t))).status).toBe(200);
    expect(await gasto()).toBeLessThanOrEqual(100_000);
  });

  /** Um teste de correção já feito, com o gasto que ele teve. */
  const ensaio = (colunas: string, valores: string, tarefaId: string | null = null) =>
    pool.query(
      `insert into public.trabalhadores_ensaios (organization_id, tarefa_id, agent_id, ${colunas})
       select $1, $2, id, ${valores} from public.ai_agents where organization_id = $1`,
      [e.org, tarefaId],
    );
  const semOutrosLimites = async () => {
    await pool.query("insert into public.ai_agents (organization_id, name, system_prompt) values ($1, 'Agente fictício', 'x')", [e.org]);
    await pool.query("update public.trabalhadores_equipe set custo_por_execucao_centavos = 2000 where id = $1", [e.trabalhador]);
    await pool.query("update public.trabalhadores_tarefas set verba_centavos = 2000 where id = $1", [id]);
  };

  it.each([["da empresa", null], ["do trabalhador", "tarefa"]])("o que os testes de correção gastaram conta no teto do mês %s", async (de, ligado) => {
    await semOutrosLimites();
    if (ligado) await pool.query("update public.trabalhadores_equipe set custo_por_mes_centavos = 100 where id = $1", [e.trabalhador]);
    else await configurar(e.org, "custo_por_mes_centavos", 100);
    await ensaio("custo_microdolares", "900000", ligado && (await criar(e)));
    const visto = gastador();
    const uma = () => chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t));
    expect((await uma()).status).toBe(200);
    expect(visto.autorizados[0]).toBeGreaterThan(5_000);
    expect(await gasto()).toBeLessThan(100_000);
    while ((await uma()).status === 200);
    expect(await gasto()).toBeLessThanOrEqual(100_000);
    expect(await execucoes(id), de).toEqual(["parando/limite_do_mes"]);
  });

  it("a reserva espera quem está reservando para um teste, e lê a conta depois dele", async () => {
    await semOutrosLimites();
    await configurar(e.org, "custo_por_mes_centavos", 100);
    await ensaio("custo_microdolares", "0");
    const db = await pool.connect();
    try {
      await db.query("begin");
      expect((await db.query("select resta::int, limite from public.fn_trabalhadores_resta($1, null, null, true)", [e.org])).rows).toEqual([{ resta: 1_000_000, limite: "limite_do_mes" }]);
      const reserva = valor<{ antes: number; reservado: number }>("select public.fn_trabalhadores_reservar($1, $2, 1, 5000000)", [t.execucao_id, t.posse_id]);
      await new Promise((r) => setTimeout(r, 300));
      await db.query("update public.trabalhadores_ensaios set custo_microdolares = 900000 where organization_id = $1", [e.org]);
      await db.query("commit");
      expect(await reserva).toEqual({ antes: 0, reservado: 99_999 });
    } finally {
      await db.query("rollback");
      db.release();
    }
  });

  it("virada do mês: o que terminou antes sai da conta; o que atravessou conta inteiro", async () => {
    await semOutrosLimites();
    const doMes = () => valor<number>("select public.fn_trabalhadores_gasto_do_mes($1)::int", [e.org]);
    const inicio = "(select date_trunc('month', public.fn_dia_civil_da_organizacao(id, now())::timestamp) at time zone timezone from public.organizations where id = $1)";
    const execucao = async (terminada: string) => pool.query(
      `update public.trabalhadores_execucoes set situacao = 'falhou', modalidade = 'chave', custo_microdolares = 10,
              iniciada_em = ${inicio} - interval '20 minutes', terminada_em = ${inicio} ${terminada} where organization_id = $1 and tarefa_id = $2`, [e.org, await criar(e)]);
    await execucao("- interval '5 minutes'");
    expect(await doMes()).toBe(0);
    await execucao("+ interval '5 minutes'");
    expect(await doMes()).toBe(10);
    await ensaio("custo_microdolares, created_at, gasto_em", `1000, ${inicio} - interval '1 hour', ${inicio} - interval '1 minute'`);
    expect(await doMes()).toBe(10);
    await ensaio("custo_microdolares, created_at, gasto_em", `100, ${inicio} - interval '1 hour', ${inicio} + interval '1 minute'`);
    expect(await doMes()).toBe(110);
  });

  it("conversa longa que o fornecedor já contou segue com pouca verba; a mesma, nunca contada, para com o motivo", async () => {
    // 50 centavos de verba, e 210 mil bytes: pelo máximo, só a entrada passaria de 52 centavos.
    const longa = [{ role: "user", content: "x ".repeat(90_000) }];
    const mais = [...longa, { role: "assistant", content: "ok" }, { role: "user", content: "y ".repeat(15_000) }];
    responder(eventosDe(60_000, 20));
    expect((await chamar(rMensagens, { ...MENSAGEM, messages: longa }, da(t))).status).toBe(200);
    expect((await chamar(rMensagens, { ...MENSAGEM, messages: mais }, da(t))).status).toBe(200);
    expect((await chamar(rMensagens, { ...MENSAGEM, messages: [...mais].reverse() }, da(t))).status).toBe(403);
    expect(await execucoes(id)).toEqual(["parando/limite_de_verba"]);
  });

  it("resposta cortada no meio conta o máximo autorizado", async () => {
    buscar.mockImplementation(async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(eventosDe(1000, 200).split("event: message_delta")[0]));
        c.enqueue(new TextEncoder().encode("event: x\n\n"));
      },
    }), { headers: { "content-type": "text/event-stream" } }));
    const r = await rMensagens.POST(pedido("POST", "x", { ...MENSAGEM, max_tokens: 2000 }, da(t)));
    const leitor = r.body!.getReader();
    await leitor.read();
    await leitor.read();
    await leitor.cancel();
    expect(await gasto()).toBe(22_000); // 1000 × US$ 2 + 2000 × US$ 10 por milhão
  });

  it("resposta inteira em JSON formatado conta o que o fornecedor declara", async () => {
    responder(JSON.stringify({ type: "message", content: [], usage: { input_tokens: 1000, output_tokens: 3000 } }, null, 2), 200, { "content-type": "application/json" });
    expect((await chamar(rMensagens, { ...MENSAGEM, stream: false, max_tokens: 4000 }, da(t))).status).toBe(200);
    expect(await gasto()).toBe(32_000);
  });

  it("conexão que cai depois do envio conta o pior caso; a que nem saiu não conta", async () => {
    const cair = (code: string) => buscar.mockRejectedValueOnce(new TypeError("fetch failed", { cause: Object.assign(new Error("fictício"), { code }) }));
    cair("ECONNREFUSED");
    expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t))).status).toBe(502);
    expect(await gasto()).toBe(0);
    cair("ECONNRESET");
    expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t))).status).toBe(502);
    expect(await gasto()).toBeGreaterThan(20_000);
    // E a vez foi devolvida: a próxima chamada não espera.
    responder(eventosDe(1, 1));
    expect((await chamar(rMensagens, MENSAGEM, da(t))).status).toBe(200);
  });

  describe("consumo reservado antes de sair", () => {
    const naTarefa = () => valor<number>("select gasto_microdolares from public.trabalhadores_tarefas where id = $1", [id]);
    let duranteAChamada = 0;
    /** O pedido sai e, daí em diante, o banco não aceita o acerto. */
    const semGravar = () =>
      buscar.mockImplementation(async () => {
        duranteAChamada = await gasto();
        acerto.falha = true;
        return new Response(eventosDe(1000, 200), { headers: { "content-type": "text/event-stream" } });
      });
    beforeEach(() => void (duranteAChamada = 0));
    afterEach(() => void (acerto.falha = false));

    it("enquanto a resposta não chega, o máximo autorizado já conta, sem parar a execução", async () => {
      let ordem: unknown;
      buscar.mockImplementation(async () => {
        duranteAChamada = await gasto();
        ordem = (await chamar(rSinal, posseDe(t))).dados;
        return new Response(eventosDe(1000, 200), { headers: { "content-type": "text/event-stream" } });
      });
      expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 64_000 }, da(t))).status).toBe(200);
      expect(duranteAChamada).toBeGreaterThan(450_000);
      expect(duranteAChamada).toBeLessThan(500_000);
      expect(ordem).toEqual({ ordem: "continue" });
      expect(await gasto()).toBe(4000);
    });

    it("consumo que não foi gravado vale o reservado, e a chamada seguinte acerta antes de gastar", async () => {
      semGravar();
      expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t))).status).toBe(200);
      expect(duranteAChamada).toBeGreaterThan(20_000);
      expect(await gasto()).toBe(duranteAChamada);
      // Sem conseguir acertar, não sai outra chamada paga.
      expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t))).status).toBe(502);
      expect(buscar).toHaveBeenCalledTimes(1);
      acerto.falha = false;
      responder(eventosDe(1000, 200));
      expect((await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t))).status).toBe(200);
      expect(await valor("select concat_ws('/', entrada, saida, custo_microdolares) from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe("2000/400/8000");
    });

    it("no fim da execução o acerto é tentado de novo; sem ele, a tarefa fica com o reservado", async () => {
      semGravar();
      await chamar(rMensagens, { ...MENSAGEM, max_tokens: 2000 }, da(t));
      const reservado = duranteAChamada;
      expect((await chamar(rEncerrar, { ...posseDe(t), motivo: "sem_permissao" })).status).toBe(200);
      expect([await gasto(), await naTarefa()]).toEqual([reservado, reservado]);
      acerto.falha = false;
      // O executor repete o encerramento quando a resposta se perde.
      expect((await chamar(rEncerrar, { ...posseDe(t), motivo: "sem_permissao" })).status).toBe(200);
      expect([await gasto(), await naTarefa()]).toEqual([4000, 4000]);
      await chamar(rEncerrar, { ...posseDe(t), motivo: "sem_permissao" });
      expect([await gasto(), await naTarefa()]).toEqual([4000, 4000]);
    });

    it("o que o fornecedor recusa devolve a reserva", async () => {
      responder('{"type":"error"}', 429);
      expect((await chamar(rMensagens, MENSAGEM, da(t))).status).toBe(429);
      expect(await gasto()).toBe(0);
    });
  });

  describe("verba reservada por outra chamada em andamento", () => {
    /** Um teste de correção com um caso, ligado à tarefa. */
    async function testeDe(tarefaId: string | null): Promise<string> {
      const { agente, versao } = await agenteNoAr(e.org, await membro(e.org, "admin"), undefined, `Agente ${randomUUID()}`);
      const ensaioId = await valor<string>(
        `insert into public.trabalhadores_ensaios (organization_id, tarefa_id, agent_id, versao_atual_id, versao_candidata_id, impressao_candidata)
         values ($1, $2, $3, $4, $4, 'ficticia') returning id`, [e.org, tarefaId, agente, versao]);
      await pool.query(
        `insert into public.trabalhadores_ensaio_casos (organization_id, ensaio_id, ordem, contexto, pergunta)
         values ($1, $2, 1, '{"historico": [], "nao_pode_piorar": false}', 'Pergunta fictícia?')`, [e.org, ensaioId]);
      return ensaioId;
    }
    const comReserva = (ensaioId: string, reservado: number, gastoTotal = reservado, minutos = 10) => pool.query(
      `with n as (update public.trabalhadores_ensaios set custo_microdolares = $2, reservado_microdolares = $3, gasto_em = now(),
                         reserva_ate = now() + make_interval(mins => $4) where id = $1 returning tarefa_id)
       update public.trabalhadores_tarefas set gasto_microdolares = $2 where id = (select tarefa_id from n)`,
      [ensaioId, gastoTotal, reservado, minutos]);
    const relogio = (motor: MotorDoEnsaio) => avancarEnsaios(bancoDoNucleo(pool), pool, "r", motor);
    const pedirAoModelo = (cabecalhos = da(t)) => rMensagens.POST(pedido("POST", "x", { ...MENSAGEM, max_tokens: 64_000 }, cabecalhos));
    beforeEach(() => pool.query("delete from public.trabalhadores_ensaios"));

    it("tarefa de meio dólar com um teste barato ao mesmo tempo termina as duas coisas", async () => {
      const ensaioId = await testeDe(id);
      const visto: unknown[] = [];
      let respostas = 0;
      const motor: MotorDoEnsaio = {
        responder: async () => {
          respostas += 1;
          const r = await pedirAoModelo();
          visto.push([r.status, Number(r.headers.get("retry-after")) > 0, (await chamar(rSinal, posseDe(t))).dados]);
          return { ok: true, data: { status: "ok", final_text: `Resposta ${respostas}`, tool_calls: [], guardrails: { passou: true }, cost_cents: 1 } } as never;
        },
        julgar: async () => ({ resultado: "melhor", motivo: "mais_clara", custo_microdolares: 500 }),
      };
      // O trabalhador está no meio de uma resposta, que segura a verba toda: o teste não anda, e nenhum caso falha.
      buscar.mockImplementation(async () => {
        await relogio(motor);
        return new Response(eventosDe(1000, 200), { headers: { "content-type": "text/event-stream" } });
      });
      const primeira = await pedirAoModelo();
      await primeira.text();
      expect([primeira.status, respostas]).toEqual([200, 0]);
      expect(await valor("select atual from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaioId])).toBeNull();

      // Agora é o teste que a segura: o trabalhador espera, sem parar.
      responder(eventosDe(1000, 200));
      await relogio(motor);
      expect(visto).toEqual(Array(2).fill([429, true, { ordem: "continue" }]));
      expect(await execucoes(id)).toEqual(["rodando"]);
      expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [ensaioId])).toBe("concluido");
      const depois = await pedirAoModelo();
      await depois.text();
      expect(depois.status).toBe(200);
      await entregar({ ...t, organization_id: e.org, tarefa_id: id } as never);
      expect((await chamar(rEncerrar, { ...posseDe(t), motivo: null })).dados).toEqual({ situacao: "concluida" });
      expect(await tarefa(id)).toBe("concluida");
      expect(await valor("select gasto_microdolares from public.trabalhadores_tarefas where id = $1", [id])).toBe(2 * 4000 + 2 * 10_000 + 500);
      expect(await valor("select reservado_microdolares from public.trabalhadores_ensaios where id = $1", [ensaioId])).toBe(0);
    });

    it("a mesma verba já gasta, e não reservada, para com o motivo certo", async () => {
      await comReserva(await testeDe(id), 0, 500_000);
      expect((await pedirAoModelo()).status).toBe(403);
      expect(await execucoes(id)).toEqual(["parando/limite_de_verba"]);
      expect(buscar).not.toHaveBeenCalled();
    });

    it("reservado e gasto juntos: espera só se o que já saiu deixa caber", async () => {
      const ensaioId = await testeDe(id);
      await comReserva(ensaioId, 100_000, 500_000);
      expect((await pedirAoModelo()).status).toBe(429);
      await comReserva(ensaioId, 1_000, 500_000);
      expect((await pedirAoModelo()).status).toBe(403);
      expect(await execucoes(id)).toEqual(["parando/limite_de_verba"]);
    });

    it("reserva de quem sumiu vence, e a espera acaba", async () => {
      const ensaioId = await testeDe(id);
      await comReserva(ensaioId, 500_000);
      expect((await pedirAoModelo()).status).toBe(429);
      expect((await chamar(rSinal, posseDe(t))).dados).toEqual({ ordem: "continue" });
      await comReserva(ensaioId, 500_000, 500_000, -1);
      expect((await pedirAoModelo()).status).toBe(403);
      expect((await chamar(rSinal, posseDe(t))).dados).toEqual({ ordem: "pare" });
      expect(await execucoes(id)).toEqual(["parando/limite_de_verba"]);
    });

    it("reserva alheia não encurta a resposta: ela espera, e depois sai inteira", async () => {
      const reservar = () => valor<Record<string, unknown>>("select public.fn_trabalhadores_reservar($1, $2, 1000, 300000)", [t.execucao_id, t.posse_id]);
      const ensaioId = await testeDe(id);
      await comReserva(ensaioId, 300_000);
      expect(await reservar()).toEqual({ antes: 0, reservado: 0, espere: true });
      await comReserva(ensaioId, 0);
      expect(await reservar()).toEqual({ antes: 0, reservado: 300_000 });
    });

    it("a que o aplicativo deixou aberta nesta execução vira gasto na chamada seguinte, e no fim dela", async () => {
      const reservar = (maximo: number) =>
        valor<Record<string, unknown>>("select public.fn_trabalhadores_reservar($1, $2, 100000, $3)", [t.execucao_id, t.posse_id, maximo]);
      const reservado = () => valor("select reservado_microdolares from public.trabalhadores_execucoes where id = $1", [t.execucao_id]);
      expect(await reservar(300_000)).toEqual({ antes: 0, reservado: 300_000 });
      expect(await reservar(150_000)).toEqual({ antes: 300_000, reservado: 150_000 });
      expect(await reservado()).toBe(150_000);
      expect(await reservar(150_000)).toEqual({ antes: 450_000, reservado: 0, limite: "limite_de_verba" });
      expect(await reservado()).toBe(0);
      await pool.query("update public.trabalhadores_execucoes set custo_microdolares = 0 where id = $1", [t.execucao_id]);
      await reservar(300_000);
      await chamar(rEncerrar, { ...posseDe(t), motivo: "erro_do_programa" });
      expect(await reservado()).toBe(0);
      expect(await valor("select gasto_microdolares from public.trabalhadores_tarefas where id = $1", [id])).toBe(300_000);
    });

    it.each(["empresa", "trabalhador", "tarefa de cima"])("vale para o limite de %s: espera a reserva, para no gasto", async (de) => {
      await pool.query("update public.trabalhadores_equipe set custo_por_execucao_centavos = 2000 where id = $1", [e.trabalhador]);
      await pool.query("update public.trabalhadores_tarefas set verba_centavos = 2000 where id = $1", [id]);
      let ligado: string | null = null;
      if (de === "empresa") await configurar(e.org, "custo_por_mes_centavos", 100);
      else if (de === "trabalhador") {
        await pool.query("update public.trabalhadores_equipe set custo_por_mes_centavos = 100 where id = $1", [e.trabalhador]);
        ligado = await criar(e);
      } else {
        ligado = await criar(e, { verba_centavos: 100 });
        const db = await pool.connect();
        await db.query("set session_replication_role = replica");
        await db.query("update public.trabalhadores_tarefas set tarefa_mae_id = $2, verba_centavos = null where id = $1", [id, ligado]);
        await db.query("set session_replication_role = origin");
        db.release();
      }
      const ensaioId = await testeDe(ligado);
      await comReserva(ensaioId, 1_000_000);
      expect((await pedirAoModelo()).status).toBe(429);
      expect(await execucoes(id)).toEqual(["rodando"]);
      await comReserva(ensaioId, 0, 1_000_000);
      expect((await pedirAoModelo()).status).toBe(403);
      expect(await execucoes(id)).toEqual([de === "tarefa de cima" ? "parando/limite_de_verba" : "parando/limite_do_mes"]);
      expect(buscar).not.toHaveBeenCalled();
    });

    it("com o mês só reservado, a próxima tarefa não é dada como sem limite", async () => {
      await configurar(e.org, "custo_por_mes_centavos", 100);
      await chamar(rEncerrar, { ...posseDe(t), motivo: "erro_do_programa" });
      const outra = await criar(e);
      await comReserva(await testeDe(null), 0, 1_000_000);
      expect(await pedirTrabalho("claude_code", "chave")).toBeNull();
      expect(await tarefa(outra)).toBe("na_fila/limite_do_mes");
      await pool.query("update public.trabalhadores_ensaios set reservado_microdolares = 1000000, reserva_ate = now() + interval '1 minute'");
      expect(await pedirTrabalho("claude_code", "chave")).not.toBeNull();
      expect(await execucoes(outra)).toEqual(["rodando"]);
    });

    it("um teste que espera não segura os das outras empresas", async () => {
      const esperam = [await testeDe(id), await testeDe(id), await testeDe(id)];
      await pool.query("update public.trabalhadores_execucoes set custo_microdolares = 499999, reservado_microdolares = 499999, reserva_ate = prazo_em where id = $1", [t.execucao_id]);
      await pool.query("update public.trabalhadores_ensaios set created_at = now() - interval '10 minutes'");
      const livre = await testeDe(null);
      const motor = {
        responder: async () => ({ ok: true, data: { status: "ok", final_text: null, tool_calls: [], cost_cents: 1 } }),
        julgar: async () => ({ resultado: "igual", motivo: "mais_clara", custo_microdolares: 500 }),
      } as unknown as MotorDoEnsaio;
      expect(await relogio(motor)).toBe(0);
      expect(await relogio(motor)).toBe(2);
      expect(await valor("select custo_microdolares > 0 from public.trabalhadores_ensaios where id = $1", [livre])).toBe(true);
      expect(await valor("select count(*)::int from public.trabalhadores_ensaio_casos where ensaio_id = any($1) and atual is null", [esperam])).toBe(3);
    });

    it("chamadas e testes ao mesmo tempo nunca passam da verba da tarefa", async () => {
      await testeDe(id);
      const somas: number[] = [];
      const medir = async () => void somas.push(await valor<number>("select public.fn_trabalhadores_comprometido($1, $2)", [e.org, id]));
      buscar.mockImplementation(async (_url, opcoes) => {
        await medir();
        const { max_tokens } = JSON.parse(opcoes!.body as string) as { max_tokens: number };
        return new Response(eventosDe(500, Math.min(max_tokens, 9_000)), { headers: { "content-type": "text/event-stream" } });
      });
      // Como o de verdade, o motor não gasta mais que o reservado para ele.
      const ate = async (custo: number) => {
        await medir();
        return Math.min(custo, await valor<number>("select reservado_microdolares from public.trabalhadores_ensaios where tarefa_id = $1", [id]));
      };
      const motor: MotorDoEnsaio = {
        responder: async () => ({ ok: true, data: { status: "ok", final_text: String(Math.random()), tool_calls: [], cost_cents: (await ate(120_000)) / 10_000 } }) as never,
        julgar: async () => ({ resultado: "melhor", motivo: "mais_clara", custo_microdolares: await ate(60_000) }),
      };
      for (let n = 0; n < 6; n += 1) {
        await Promise.all([relogio(motor), relogio(motor), ...[1, 2, 3].map(() => pedirAoModelo().then((r) => r.text()))]);
        await medir();
      }
      expect(Math.max(...somas)).toBeLessThanOrEqual(500_000);
      expect(somas.length).toBeGreaterThan(8);
      expect(await valor("select count(*)::int from public.trabalhadores_ensaios where reservado_microdolares <> 0")).toBe(0);
      expect(TETOS_DO_ENSAIO.reservaDaResposta).toBe(500_000);
    });
  });

  it("posse trocada, execução parada ou por conta não usam a chave", async () => {
    responder(eventosDe(1, 1));
    expect((await chamar(rMensagens, MENSAGEM, da(t, randomUUID()))).status).toBe(403);
    expect((await chamar(rMensagens, MENSAGEM, certo)).status).toBe(403);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'parando' where id = $1", [t.execucao_id]);
    expect((await chamar(rMensagens, MENSAGEM, da(t))).status).toBe(403);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'rodando', modalidade = 'conta' where id = $1", [t.execucao_id]);
    expect((await chamar(rMensagens, MENSAGEM, da(t))).status).toBe(403);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("chave de um fornecedor não serve ao outro", async () => {
    responder("{}");
    expect((await chamar(rRespostas, { model: "x", input: "oi" }, da(t))).status).toBe(401);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("o que o fornecedor recusa volta como veio; redirecionamento não é seguido", async () => {
    for (const status of [401, 402, 403, 429, 500, 529]) {
      responder('{"type":"error"}', status, { "retry-after": "7" });
      const r = await rMensagens.POST(pedido("POST", "x", MENSAGEM, da(t)));
      expect([r.status, r.headers.get("retry-after"), await r.text()]).toEqual([status, "7", '{"type":"error"}']);
    }
    responder("", 302, { location: "https://outro.test" });
    expect((await chamar(rMensagens, MENSAGEM, da(t))).status).toBe(502);
    expect(buscar.mock.calls.every(([, o]) => o?.redirect === "manual")).toBe(true);
  });

  it("contar tokens vai ao endereço certo e não soma consumo", async () => {
    responder('{"input_tokens":7}');
    expect((await chamar(rContagem, MENSAGEM, da(t))).texto).toBe('{"input_tokens":7}');
    expect(buscar.mock.calls[0]![0]).toBe("https://api.anthropic.com/v1/messages/count_tokens");
    expect(await valor("select entrada from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe(0);
  });

  it("corpo comprimido, repetido ou com recurso do fornecedor não sai daqui", async () => {
    responder("{}");
    expect((await chamar(rMensagens, MENSAGEM, { ...da(t), "content-encoding": "gzip" })).status).toBe(415);
    expect((await chamar(rMensagens, { ...MENSAGEM, tools: [{ type: "web_search_20250305", name: "web_search" }] }, da(t))).status).toBe(403);
    expect((await chamar(rMensagens, { ...MENSAGEM, mcp_servers: [] }, da(t))).status).toBe(403);
    expect(buscar).not.toHaveBeenCalled();
  });
});

describe("estado do servidor", () => {
  const estado = {
    programa: "claude_code", modalidade: "conta", versao_do_programa: "1", versao_do_executor: "1", saudavel: true,
    conta: "conectada", conta_valida_ate: null, conta_resumo: "aaaaaaaaaaaaaaaaaaaa", conta_sessao: "a1".repeat(16),
  };
  it("login que mudou de dono desliga a conta; login que saiu espera a mesma pessoa", async () => {
    const c = await conta(e, e.autor, "conta");
    await pool.query("update public.trabalhadores_contas set resumo = 'aaaaaaaaaaaaaaaaaaaa', sessao = repeat('a1', 16) where id = $1", [c]);
    const situacao = () => valor("select situacao from public.trabalhadores_contas where id = $1", [c]);
    expect((await chamar(rEstado, estado)).dados).toEqual({ ok: true });
    expect(await situacao()).toBe("conectada");
    await chamar(rEstado, { ...estado, conta: "desconectada", conta_resumo: null });
    expect(await situacao()).toBe("vencida");
    await chamar(rEstado, estado);
    expect(await situacao()).toBe("conectada");
    await chamar(rEstado, { ...estado, conta_resumo: "bbbbbbbbbbbbbbbbbbbb" });
    expect(await situacao()).toBe("desconectada");
  });

  it("o Codex só diz de quem é o login depois do primeiro trabalho: a conta segue ligada, e a troca é acusada dali em diante", async () => {
    const codex = { ...estado, programa: "codex", conta_resumo: null };
    const c = await valor(
      `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao, sessao) values ($1, $2, 'codex', 'conta', 'conectada', repeat('a1', 16)) returning id`,
      [e.org, e.autor],
    );
    const linha = () => valor("select concat_ws('/', situacao, resumo) from public.trabalhadores_contas where id = $1", [c]);
    await chamar(rEstado, codex);
    expect(await linha()).toBe("conectada");
    await chamar(rEstado, { ...codex, conta_resumo: "a".repeat(20) });
    expect(await linha()).toBe(`conectada/${"a".repeat(20)}`);
    await chamar(rEstado, codex);
    expect(await linha()).toBe(`conectada/${"a".repeat(20)}`);
    await chamar(rEstado, { ...codex, conta_resumo: "b".repeat(20) });
    expect(await linha()).toBe(`desconectada/${"a".repeat(20)}`);
  });
});
