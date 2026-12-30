/**
 * O menu não pode desfazer outra escrita na conversa (#6122).
 * Intercalamos no envio ou na última fronteira antes de chegar ao Postgres,
 * sem temporizadores. Só o envio é dublado. O handoff e a auditoria abrem
 * cliente próprio: também vão ao banco efêmero, com os embeds do PostgREST.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { chavesDoModoIaComDono } from "@/lib/ai/elegibilidade/ia-com-dono";
import { atenderMenuSemIa } from "@/lib/atendimento/menu/atender";
import { CHAVE_NO_METADATA, estadoAguardando } from "@/lib/atendimento/menu/decisao";
import { portasDoMenu } from "@/lib/atendimento/menu/portas";
import { FUNCAO_DO_PATCH, patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import { pgComoSupabase } from "../pg-como-supabase";
import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_AGENT_A as ana, GOV_ORG as org, GOV_SESSION as canal, seedGov } from "./gov-helpers";

const conexao = {
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
};
const pool = new Pool(conexao);
const banco = pgComoSupabase(pool);
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));

const enviar = vi.fn<() => Promise<{ status: "sent" | "failed" }>>();
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: () => enviar(),
}));

const setor = randomUUID();
const menu = {
  ativa: true,
  boas_vindas: "Escolha uma opção",
  opcoes: [
    { tipo: "pessoa", rotulo: "Ana", user_id: ana },
    { tipo: "setor", rotulo: "Suporte", sector_id: setor },
  ],
};
const anteriores = { ouvidoria: { partes: ["relato de teste"] }, origem: "site", outra: 42 };
const nova = { handoff_tecnico: { chamado: "T-1" } };
let contato: string;
let conversa: string;
let aguardando: ReturnType<typeof estadoAguardando>;

beforeAll(async () => {
  seedGov();
  await pool.query(
    `insert into platform_config (chave, valor) values
       ('MODULO_MENU_DE_ATENDIMENTO','ligado'), ('MODULO_SETORES','ligado')
     on conflict (chave) do update set valor=excluded.valor`,
  );
  await pool.query("update organizations set settings=$2 where id=$1", [
    org,
    { menu_de_atendimento: menu },
  ]);
  await pool.query(
    "insert into attendant_sectors (id, organization_id, name) values ($1,$2,'Suporte')",
    [setor, org],
  );
});
afterAll(() => pool.end());

beforeEach(async () => {
  enviar.mockReset().mockResolvedValue({ status: "sent" });
  contato = randomUUID();
  conversa = randomUUID();
  aguardando = estadoAguardando(new Date(), randomUUID());
  await pool.query(
    "insert into contacts (id, organization_id, display_name, contact_type) values ($1,$2,'Cliente do menu','cliente')",
    [contato, org],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, metadata)
     values ($1,$2,$3,$4,'open',$5)`,
    [conversa, org, contato, canal, { ...anteriores, [CHAVE_NO_METADATA]: aguardando }],
  );
});

async function ler() {
  const { rows } = await pool.query<{
    metadata: Record<string, unknown>;
    assigned_to_user_id: string | null;
    sector_id: string | null;
    status: string;
  }>(
    "select metadata, assigned_to_user_id, sector_id, status from conversations where organization_id=$1 and id=$2",
    [org, conversa],
  );
  return rows[0]!;
}

async function gravarNoMeio(gravar: Record<string, unknown>) {
  const r = await patchDaConversa(banco, { organizationId: org, conversationId: conversa, gravar });
  expect(r.ok).toBe(true);
  expect((await ler()).metadata).toMatchObject({ ...gravar, [CHAVE_NO_METADATA]: aguardando });
}

async function ligarModo() {
  // Simulamos só a escrita da chave. Na tela, o atendente precisa assumir a conversa antes.
  const r = await patchDaConversa(banco, {
    organizationId: org,
    conversationId: conversa,
    ...chavesDoModoIaComDono(true),
    colunas: { bot_silenced_until: null },
  });
  expect(r.ok).toBe(true);
  expect((await ler()).metadata).toEqual({
    ...anteriores,
    ai_com_dono: true,
    [CHAVE_NO_METADATA]: aguardando,
  });
}

// Como em conversa-metadata-escrita-por-chave: segura a primeira escrita de
// metadata (UPDATE antigo ou RPC), nunca a atribuição à pessoa.
function antesDaEscrita(
  db: ReturnType<typeof routingPgSupabase>["client"],
  antes: () => Promise<void>,
) {
  const cliente = db as unknown as {
    from: (tabela: string) => { mode: string; execute: () => Promise<unknown> };
    rpc: (nome: string, args: Record<string, unknown>) => Promise<unknown>;
  };
  const from = cliente.from.bind(cliente);
  const rpc = cliente.rpc.bind(cliente);
  let pendente = true;
  const disparar = async () => {
    if (!pendente) return;
    pendente = false;
    await antes();
  };
  cliente.from = (tabela) => {
    const q = from(tabela);
    const executar = q.execute.bind(q);
    q.execute = async () => {
      if (tabela === "conversations" && q.mode === "update") await disparar();
      return executar();
    };
    return q;
  };
  cliente.rpc = async (nome, args) => {
    if (nome === FUNCAO_DO_PATCH) await disparar();
    return rpc(nome, args);
  };
}

function mensagem(texto: string) {
  return {
    organizationId: org,
    conversationId: conversa,
    contactId: contato,
    channelSessionId: canal,
    messageId: randomUUID(),
    texto,
  };
}

async function atender(texto: string, antes?: () => Promise<void>) {
  const { client, errors } = routingPgSupabase(pool);
  const entrada = mensagem(texto);
  const gancho = vi.fn<() => Promise<void>>(antes);
  if (antes) antesDaEscrita(client, gancho);
  const resultado = await atenderMenuSemIa(client, entrada, portasDoMenu(client, entrada));
  // O runtime captura exceções, inclusive as de uma asserção no envio.
  // Conferir as promessas fora dele impede que isso vire um falso "envio_falhou".
  if (antes) {
    expect(gancho).toHaveBeenCalledTimes(1);
    await gancho.mock.results[0]!.value;
  }
  expect(errors).toEqual([]);
  expect(enviar).toHaveBeenCalledTimes(1);
  await enviar.mock.results[0]!.value;
  return resultado;
}

describe("o menu escreve só a sua chave em conversations.metadata", () => {
  it("controle: repete uma vez com o modo já ligado antes da leitura", async () => {
    await ligarModo();
    expect(await atender("?")).toEqual({ tratado: true, motivo: "menu_repetido" });
    expect((await ler()).metadata).toEqual({
      ...anteriores,
      ai_com_dono: true,
      menu_de_atendimento: expect.objectContaining({ estado: "repetiu", repeticao: 1 }),
    });
  });

  it("repetição: mantém IA com o dono ligada durante o envio", async () => {
    enviar.mockImplementationOnce(async () => {
      await ligarModo();
      return { status: "sent" };
    });
    expect(await atender("?")).toEqual({ tratado: true, motivo: "menu_repetido" });
    const { metadata } = await ler();
    expect(metadata.menu_de_atendimento).toMatchObject({ estado: "repetiu", repeticao: 1 });
    expect(metadata).toMatchObject({ ...anteriores, ai_com_dono: true });
  });

  it("pessoa: mantém a chave gravada depois do aviso, antes de concluir", async () => {
    const r = await atender("1", async () => {
      expect(enviar).toHaveBeenCalledTimes(1);
      expect((await ler()).assigned_to_user_id).toBe(ana);
      await gravarNoMeio(nova);
    });
    expect(r).toEqual({ tratado: true, motivo: "pessoa_atribuida" });
    const c = await ler();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata.menu_de_atendimento).toMatchObject({
      estado: "concluido",
      desfecho: "pessoa:1",
    });
    expect(c.metadata).toMatchObject({ ...anteriores, ...nova });
  });

  it("setor: preserva a origem e a chave gravada antes de definir o setor", async () => {
    const r = await atender("2", async () => {
      expect((await ler()).sector_id).toBeNull();
      await gravarNoMeio(nova);
    });
    expect(r).toEqual({ tratado: true, motivo: "setor" });
    const c = await ler();
    expect(c).toMatchObject({ sector_id: setor, status: "pending" });
    expect(c.metadata).toMatchObject({
      ...anteriores,
      ...nova,
      setor_origem: "automacao",
      menu_de_atendimento: { estado: "concluido", desfecho: "setor:2" },
    });
  });

  it("setor: preserva também a chave gravada no aviso, depois da passagem", async () => {
    enviar.mockImplementationOnce(async () => {
      expect(await ler()).toMatchObject({
        sector_id: setor,
        status: "pending",
        metadata: { setor_origem: "automacao" },
      });
      await gravarNoMeio(nova);
      return { status: "sent" };
    });
    expect(await atender("2")).toEqual({ tratado: true, motivo: "setor" });
    const c = await ler();
    expect(c.sector_id).toBe(setor);
    expect(c.metadata).toMatchObject({
      setor_origem: "automacao",
      menu_de_atendimento: { estado: "concluido", desfecho: "setor:2" },
    });
    expect(c.metadata).toMatchObject({ ...anteriores, ...nova });
  });

  it("envio recusado: libera a posse sem apagar a escrita feita durante o envio", async () => {
    await pool.query("update conversations set metadata=$3 where organization_id=$1 and id=$2", [
      org,
      conversa,
      anteriores,
    ]);
    enviar.mockImplementationOnce(async () => {
      const antes = (await ler()).metadata;
      expect(antes.menu_de_atendimento).toMatchObject({ estado: "aguardando" });
      const r = await patchDaConversa(banco, {
        organizationId: org,
        conversationId: conversa,
        gravar: nova,
      });
      expect(r.ok).toBe(true);
      expect((await ler()).metadata).toEqual({ ...antes, ...nova });
      return { status: "failed" };
    });
    expect(await atender("oi")).toEqual({ tratado: false, motivo: "envio_falhou" });
    const { metadata } = await ler();
    expect(metadata).not.toHaveProperty(CHAVE_NO_METADATA);
    enviar.mockClear();
    expect(await atender("oi de novo")).toEqual({ tratado: true, motivo: "menu_enviado" });
    expect((await ler()).metadata.menu_de_atendimento).toMatchObject({ estado: "aguardando" });
    expect(metadata).toEqual({ ...anteriores, ...nova });
  });

  it("anonimização durante o envio: não restaura o relato apagado", async () => {
    enviar.mockImplementationOnce(async () => {
      expect((await ler()).metadata.ouvidoria).toEqual(anteriores.ouvidoria);
      await pool.query("select public.fn_lgpd_cascade_redact_contact($1,$2,null)", [org, contato]);
      expect((await ler()).metadata).toEqual({});
      return { status: "sent" };
    });
    expect(await atender("?")).toEqual({ tratado: true, motivo: "menu_repetido" });
    const { metadata } = await ler();
    expect(metadata.menu_de_atendimento).toMatchObject({ estado: "repetiu", repeticao: 1 });
    expect(metadata).toEqual({
      [CHAVE_NO_METADATA]: expect.objectContaining({ estado: "repetiu" }),
    });
  });
});

describe("falha de gravação depois de repetir o menu", () => {
  it("o banco recusa a repetição e a conversa vai para a fila humana", async () => {
    // Uma conexão só para o menu. O handoff usa a dele e pode gravar normalmente.
    const sessao = new Pool({ ...conexao, max: 1 });
    try {
      const { client, errors } = routingPgSupabase(sessao);
      const entrada = mensagem("?");
      enviar
        .mockImplementationOnce(async () => {
          await sessao.query("set default_transaction_read_only = on");
          return { status: "sent" };
        })
        .mockImplementationOnce(async () => {
          // O aviso de encaminhamento vem antes de gravar o estado terminal.
          await sessao.query("set default_transaction_read_only = off");
          return { status: "sent" };
        });
      const r = await atenderMenuSemIa(client, entrada, portasDoMenu(client, entrada));
      expect(errors).toEqual([expect.objectContaining({ code: "25006" })]);
      expect(r).toEqual({ tratado: true, motivo: "estado_nao_gravado" });
      expect(enviar).toHaveBeenCalledTimes(2);
      expect(await ler()).toMatchObject({
        status: "pending",
        metadata: {
          ...anteriores,
          menu_de_atendimento: { estado: "concluido", desfecho: "estado_nao_gravado" },
        },
      });
    } finally {
      await sessao.end();
    }
  });

  it("a conversa desaparece durante o envio e zero linhas não confirma a repetição", async () => {
    enviar.mockImplementationOnce(async () => {
      const apagada = await pool.query(
        "delete from conversations where organization_id=$1 and id=$2",
        [org, conversa],
      );
      expect(apagada.rowCount).toBe(1);
      return { status: "sent" };
    });
    const { client, errors } = routingPgSupabase(pool);
    const entrada = mensagem("?");
    const r = await atenderMenuSemIa(client, entrada, portasDoMenu(client, entrada));
    await enviar.mock.results[0]!.value;
    expect(await ler()).toBeUndefined();
    expect(errors).toEqual([]);
    expect(r).toEqual({ tratado: true, motivo: "estado_nao_gravado" });
    expect(enviar).toHaveBeenCalledTimes(2);
  });
});
