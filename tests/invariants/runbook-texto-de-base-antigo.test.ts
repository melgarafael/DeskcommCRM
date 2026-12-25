import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  insertPlaybookVersion,
  loadPlaybook,
  setPlaybookPointer,
} from "@/lib/agent-engine/agent/playbook";
import { PLATFORM_PLAYBOOK_PATH, seedPlatformPlaybook } from "@/lib/agent-engine/agent/playbook-seed";

/**
 * O runbook `trocar-texto-de-base-antigo.md` (#7034), EXECUTADO.
 *
 * Os blocos são lidos do próprio documento e rodados no bash contra o banco com o
 * baseline aplicado; só a `psql_vps` da preparação (que sobe um contêiner na VPS)
 * é trocada pelo psql do contêiner de teste. Quem editar um comando do runbook e
 * quebrá-lo descobre aqui, e não na instalação de alguém.
 *
 * A fixture é o `platform.md` como saía até a v1.21 (pai do commit 209feac959).
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 2,
});

const RUNBOOK = readFileSync("docs/runbooks/trocar-texto-de-base-antigo.md", "utf8");
const FIXTURE_ANTIGA = "tests/fixtures/platform-antes-da-v1.22.0.md";
const ANTIGO = readFileSync(FIXTURE_ANTIGA, "utf8");
const NOVO = readFileSync(PLATFORM_PLAYBOOK_PATH, "utf8");
const PERSONALIZADO = `${ANTIGO}\n## Regras da casa\n\n- Diga "oi, 'tudo' bem?" e cite R$ 10 e \\n literais.\n`;
const ORG = "cccccccc-0000-4000-8000-000000007034";

/** Blocos de código de uma seção `## …`, na ordem em que aparecem. */
function blocos(secao: string, linguagem: "bash" | "sql"): string[] {
  const corpo = RUNBOOK.split(/^## /m).find((s) => s.startsWith(secao));
  if (corpo === undefined) throw new Error(`seção "${secao}" não existe no runbook`);
  return [...corpo.matchAll(new RegExp("^```" + linguagem + "\\n([\\s\\S]*?)^```$", "gm"))].map((m) => m[1]!);
}
function bloco(secao: string, linguagem: "bash" | "sql", indice: number): string {
  const achado = blocos(secao, linguagem)[indice];
  if (achado === undefined) throw new Error(`bloco ${indice} de "${secao}" não existe no runbook`);
  return achado;
}

const VER = bloco("Passo 1", "bash", 0);
const FUNCAO = bloco("Passo 2", "bash", 0);
const TROCAR = bloco("Passo 2", "bash", 1);
const COMPARAR = bloco("Passo 3", "bash", 0);
const COPIAR = bloco("Passo 3", "bash", 1);
const PUBLICAR_EDITADO = bloco("Passo 3", "bash", 2);
const VOLTAR = bloco("Passo 4", "bash", 0);
const LISTAR = bloco("Passo 4", "bash", 1);

let home = "";

/** Cada chamada é uma sessão SSH nova: só o que está em `~` sobrevive entre elas. */
function rodar(...comandos: string[]): string {
  const preparo =
    `psql_vps() { docker exec -i ${container} psql -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }\n`;
  return execFileSync("bash", ["-s"], {
    input: preparo + comandos.join("\n") + "\ntrue\n",
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });
}

async function apontado(): Promise<{ id: string; content: string }> {
  const { rows } = await pool.query<{ id: string; content: string }>(
    `select v.id, v.content from playbook_pointers p join playbook_versions v on v.id = p.version_id
      where p.organization_id is null and p.layer = 'platform'`,
  );
  expect(rows).toHaveLength(1);
  return rows[0]!;
}
async function versoes(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "select count(*)::int as n from playbook_versions where organization_id is null and layer = 'platform'",
  );
  return rows[0]!.n;
}
async function gravar(content: string): Promise<string> {
  const { id } = await insertPlaybookVersion(pool, { tenantId: null, layer: "platform", content });
  await setPlaybookPointer(pool, { tenantId: null, layer: "platform", versionId: id });
  return id;
}
const promptDoTurno = async () => (await loadPlaybook(pool, ORG)).prompt;

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "runbook-7034-"));
  // A instalação antiga: o PRIMEIRO boot gravou o texto da época.
  await pool.query("delete from playbook_pointers where organization_id is null and layer = 'platform'");
  await expect(seedPlatformPlaybook(pool, { filePath: FIXTURE_ANTIGA })).resolves.toBe("seeded");
});

afterAll(async () => {
  await pool.end();
});

describe("runbook: trocar o texto de base antigo", () => {
  it("o md5 do documento é o do texto anterior à v1.22.0, e não o do atual", () => {
    const md5 = (t: string) => createHash("md5").update(t).digest("hex");
    const citados = new Set(RUNBOOK.match(/\b[0-9a-f]{32}\b/g));
    expect([...citados]).toEqual([md5(ANTIGO)]);
    expect(md5(NOVO)).not.toBe(md5(ANTIGO));
  });

  it("padrão antigo: vê, troca pelo texto da versão, e volta atrás", async () => {
    // O problema da issue: atualizar e subir o worker não muda nada.
    await expect(seedPlatformPlaybook(pool)).resolves.toBe("kept");
    expect(await promptDoTurno()).toContain("apresente-se como assistente virtual");
    const antes = await apontado();

    expect(rodar(VER)).toContain("PADRAO ANTIGO");
    expect((await apontado()).id).toBe(antes.id);

    const saida = rodar(FUNCAO, TROCAR);
    expect(saida).toContain("TROCADO");
    expect(saida).toContain(antes.id);
    expect(readFileSync(path.join(home, "texto-de-base-anterior.txt"), "utf8").trim()).toBe(antes.id);

    const depois = await apontado();
    expect(depois.content).toBe(NOVO); // byte a byte, inclusive a quebra final
    expect(await promptDoTurno()).not.toContain("apresente-se como assistente virtual");
    expect(rodar(VER)).toContain("JA E O TEXTO DESTA VERSAO");

    // Colar de novo não faz nada, e não perde o id guardado.
    expect(rodar(FUNCAO, TROCAR)).toContain("NADA MUDOU");
    expect((await apontado()).id).toBe(depois.id);

    const lista = rodar(LISTAR);
    expect(lista).toContain(antes.id);
    expect(lista).toContain(depois.id);

    expect(rodar(VOLTAR)).toContain(antes.id);
    expect(await apontado()).toEqual(antes);
    expect(await promptDoTurno()).toContain("apresente-se como assistente virtual");
  });

  it("texto personalizado: o passo 2 se recusa e não grava nada", async () => {
    const id = await gravar(PERSONALIZADO);
    const total = await versoes();

    expect(rodar(VER)).toContain("DIFERENTE DOS DOIS: COMPARE");
    expect(rodar(FUNCAO, TROCAR)).toContain("NADA MUDOU");

    expect((await apontado()).id).toBe(id);
    expect(await versoes()).toBe(total);
  });

  it("texto personalizado: compara, publica a cópia editada e volta atrás", async () => {
    const id = await gravar(PERSONALIZADO);

    const diff = rodar(COMPARAR);
    expect(diff).toContain("< ## Regras da casa");
    expect(diff).toContain("> - Nunca afirme ser humano.");

    rodar(COPIAR);
    const copia = path.join(home, "texto-de-base-novo.md");
    const editado = readFileSync(copia, "utf8").replace(/^- Na primeira interação.*\n/m, "");
    writeFileSync(copia, editado);

    expect(rodar(FUNCAO, PUBLICAR_EDITADO)).toContain("TROCADO");
    const depois = await apontado();
    expect(depois.content).toBe(editado);
    expect(depois.content).toContain(`Diga "oi, 'tudo' bem?" e cite R$ 10 e \\n literais.`);

    rodar(VOLTAR);
    expect((await apontado()).id).toBe(id);
  });

  it("a função recusa id que não é o em uso e arquivo sem forma de texto de base", async () => {
    const antes = await apontado();
    const total = await versoes();
    const outro = "00000000-0000-4000-8000-000000000000";

    expect(rodar(FUNCAO, `publicar_texto_base ${PLATFORM_PLAYBOOK_PATH} ${outro}`)).toContain("NADA MUDOU");
    writeFileSync(path.join(home, "vazio.md"), "");
    expect(rodar(FUNCAO, `publicar_texto_base ~/vazio.md ${antes.id}`)).toContain("NADA MUDOU");

    expect(await apontado()).toEqual(antes);
    expect(await versoes()).toBe(total);
  });

  it("pelo SQL Editor: vê, publica e volta atrás com o mesmo id", async () => {
    const antes = await apontado();
    const [ver, publicar, voltar] = blocos("Pelo SQL Editor", "sql");
    // Funções no replace: o texto tem `$`, que o replace de string interpreta.
    const preencher = (sql: string) =>
      sql.replaceAll("ID_ANTERIOR", antes.id).replace("COLE_O_TEXTO_AQUI", () => NOVO);

    const visto = await pool.query(ver!);
    expect(visto.rows).toMatchObject([{ id: antes.id, e_o_padrao_antigo: true }]);

    expect((await pool.query(preencher(publicar!))).rowCount).toBe(1);
    expect((await apontado()).content).toBe(NOVO);
    // O id anterior já não está em uso: repetir não publica outra versão.
    const total = await versoes();
    expect((await pool.query(preencher(publicar!))).rowCount).toBe(0);
    expect(await versoes()).toBe(total);

    expect((await pool.query(preencher(voltar!))).rowCount).toBe(1);
    expect(await apontado()).toEqual(antes);
  });
});
