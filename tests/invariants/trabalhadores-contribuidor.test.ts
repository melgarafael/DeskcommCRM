import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { gerarPedido, registrarResultado } from "@/lib/trabalhadores/contribuidor";

import { supabaseSobrePg } from "../support/analise-pg";
import { abrirEmpresa, contratar, criar, instalar, linhas, pool, valor, type Empresa } from "./trabalhadores-apoio";

const admin = supabaseSobrePg(pool);

beforeAll(async () => {
  await instalar();
});
afterAll(() => pool.end());

/** Pela função oficial, como a tela faz. */
async function contribuicao(dados: Record<string, unknown> = {}): Promise<{ e: Empresa; id: string }> {
  const e = await abrirEmpresa();
  const trabalhador_id = await contratar(e.org, { nome: "Bia", funcoes: ["contribuidor"] });
  return { e, id: await criar(e, { trabalhador_id, tipo: "contribuir", titulo: "Soma errada", pedido: "A soma sai errada na tela.", ...dados }) };
}
const recusa = (promessa: Promise<unknown>) => promessa.then(() => "passou", (e: { codigo?: string; message: string }) => e.codigo ?? e.message);

describe("a tarefa de contribuição criada pelo caminho oficial", () => {
  it("gera o pedido, só com o que a pessoa escreveu", async () => {
    const { e, id } = await contribuicao();
    expect(await gerarPedido(admin, e.org, id)).toEqual({
      nome: `pedido-${id.slice(0, 8)}.md`,
      conteudo: "# Soma errada\n\n## Pedido\n\nA soma sai errada na tela.\n",
    });
    expect(await recusa(gerarPedido(admin, (await abrirEmpresa()).org, id))).toBe("nao_encontrado");
  });

  it("não gera depois que uma execução começou", async () => {
    const { e, id } = await contribuicao();
    await pool.query(
      `insert into public.trabalhadores_execucoes (organization_id, tarefa_id, tentativa, situacao, iniciada_em, terminada_em, programa, modalidade, autor)
       values ($1, $2, 9, 'cancelada', now(), now(), 'simulado', 'simulada', $3)`,
      [e.org, id, e.autor],
    );
    expect(await recusa(gerarPedido(admin, e.org, id))).toBe("tem_vinculo");
  });

  it("recebe o resultado uma vez: entrega, registro e conclusão", async () => {
    const { e, id } = await contribuicao();
    const { entrega_id } = await registrarResultado(admin, e.org, e.autor, id, { pesquisa: "É novo.", minuta: "", testes: "" });
    expect(await linhas("select id, tipo, titulo, conteudo from public.trabalhadores_entregas where tarefa_id = $1", [id])).toEqual([
      { id: entrega_id, tipo: "contribuicao", titulo: "Soma errada", conteudo: { texto: "É novo." } },
    ]);
    expect(await valor("select situacao from public.trabalhadores_tarefas where id = $1", [id])).toBe("concluida");
    expect(await recusa(registrarResultado(admin, e.org, e.autor, id, { pesquisa: "De novo.", minuta: "", testes: "" }))).toBe("tarefa_encerrada");
  });

  it("com o texto apagado, nada entra", async () => {
    const { e, id } = await contribuicao();
    // Entre a leitura da aplicação e a gravação: quem recusa é o banco.
    const comCorrida = new Proxy(admin, {
      get: (alvo, nome) =>
        nome === "rpc"
          ? async (funcao: string, args: Record<string, unknown>) => {
              await pool.query("update public.trabalhadores_tarefas set redigido_em = now() where id = $1", [id]);
              return alvo.rpc(funcao, args);
            }
          : (Reflect.get(alvo, nome) as unknown),
    });
    expect(await recusa(registrarResultado(comCorrida, e.org, e.autor, id, { pesquisa: "É novo.", minuta: "", testes: "" }))).toBe("tarefa_redigida");
    expect(await valor("select count(*)::int from public.trabalhadores_entregas where tarefa_id = $1", [id])).toBe(0);
  });
});
