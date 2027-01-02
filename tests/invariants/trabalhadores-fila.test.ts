import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  abrirEmpresa, comentar, contratar, criar, encerrar, entregar, erro, eventos, execucoes, instalar, ligarConta, linhas, membro, mudar, perguntar,
  pessoa, pool, propor, reivindicar, reivindicarSempre, sinal, tarefa, valor, varrer, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: a fila. O tempo é simulado movendo as datas, como dono do banco. */
beforeAll(async () => {
  await instalar();
});
/** A vaga é da instalação inteira: cada caso devolve a que usou. */
afterEach(async () => {
  await pool.query("delete from public.trabalhadores_equipe");
});
afterAll(() => pool.end());

const vencer = (t: Trabalho, sinalAntes = "0 minutes", depois = "3 minutes") =>
  pool.query(
    `update public.trabalhadores_execucoes set prazo_em = now() - $2::interval, ultimo_sinal_em = now() - $2::interval - $3::interval,
       iniciada_em = now() - interval '30 minutes' where id = $1`,
    [t.execucao_id, depois, sinalAntes],
  );
/** Dá um token fictício e a lista de ferramentas, como o servidor faz depois de reivindicar. */
async function credenciar(e: Empresa, t: Trabalho, ferramentas = ["trabalho_ver"]): Promise<string> {
  const token = await valor<string>(
    `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash)
     values ($1, $2, 'Execução fictícia', 'tok_x', decode(md5(gen_random_uuid()::text), 'hex')) returning id`,
    [e.org, e.autor],
  );
  await pool.query("update public.trabalhadores_execucoes set api_token_id = $2, ferramentas = $3 where id = $1", [
    t.execucao_id, token, ferramentas,
  ]);
  return token;
}
const chamar = (e: Empresa, t: Trabalho, token: string | null, ferramenta = "trabalho_ver") =>
  valor<{ ok: boolean; motivo: string | null; autonomia?: number; papel?: string }>(
    "select public.fn_trabalhadores_abrir_chamada($1, $2, $3, $4)", [e.org, t.execucao_id, token, ferramenta],
  );
const revogado = (token: string) => valor<boolean>("select revoked_at is not null from public.api_tokens where id = $1", [token]);

describe("Trabalhadores: criar a tarefa", () => {
  it("nasce na fila, com uma execução e os eventos numerados", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e, { de: "2030-01-01", ate: "2030-01-02" });
    expect(await tarefa(id)).toBe("na_fila");
    expect(await execucoes(id)).toEqual(["na_fila"]);
    expect(await linhas(
      `select raiz_id = id as raiz, periodo_inicio = '2030-01-01 03:00+00' as inicio, periodo_fim = '2030-01-03 03:00+00' as fim
         from public.trabalhadores_tarefas where id = $1`, [id])).toEqual([{ raiz: true, inicio: true, fim: true }]);
    expect(await linhas("select seq::int, tipo from public.trabalhadores_eventos where tarefa_id = $1", [id])).toEqual([
      { seq: 1, tipo: "tarefa_criada" },
    ]);
  });

  it("quem não pode, e o que não vale, é recusado com código", async () => {
    const e = await abrirEmpresa();
    const vizinha = await abrirEmpresa();
    const como = (autor: string, dados = {}) => erro(criar({ ...e, autor }, dados));
    expect(await como(await membro(e.org, "agent"))).toBe("trabalhadores_autor_sem_acesso");
    expect(await como(vizinha.autor)).toBe("trabalhadores_autor_sem_acesso");
    const pendente = await membro(e.org);
    await pool.query("update public.user_organizations set accepted_at = null where user_id = $1", [pendente]);
    expect(await como(pendente)).toBe("trabalhadores_autor_sem_acesso");
    const saiu = await membro(e.org, "admin");
    await pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [saiu]);
    expect(await como(saiu)).toBe("trabalhadores_autor_sem_acesso");
    expect(await como(e.autor, { trabalhador_id: vizinha.trabalhador })).toBe("trabalhadores_trabalhador_indisponivel");
    expect(await como(e.autor, { trabalhador_id: await contratar(e.org, { situacao: "pausado" }) })).toBe("trabalhadores_trabalhador_indisponivel");
    expect(await como(e.autor, { pedido: "  " })).toBe("trabalhadores_pedido_vazio");
    expect(await como(e.autor, { de: "2030-01-02", ate: "2030-01-01" })).toBe("trabalhadores_periodo_invalido");
    expect(await como(e.autor, { de: "2030-01-02" })).toBe("trabalhadores_periodo_invalido");
    expect(await como(e.autor, { depende_de: [await criar(vizinha)] })).toBe("trabalhadores_dependencia_inexistente");
    expect(await como(e.autor, { trabalhador_id: null, tipo: "testar" })).toBe("trabalhadores_sem_trabalhador");
    await pool.query("update public.organizations set settings = '{}' where id = $1", [e.org]);
    expect(await como(e.autor)).toBe("trabalhadores_empresa_desligada");
  });

  it("vínculo com alvo de outra empresa, pessoal ou em grupo é recusado", async () => {
    const e = await abrirEmpresa();
    const vizinha = await pessoa((await abrirEmpresa()).org);
    const minha = await pessoa(e.org);
    const com = (tipo: string, alvo_id: string) => erro(criar(e, { vinculos: [{ tipo, alvo_id }] }));
    for (const [tipo, alvo] of [["contato", vizinha.contato], ["conversa", vizinha.conversa], ["negocio", vizinha.negocio], ["agente", randomUUID()]] as const) {
      expect(await com(tipo, alvo)).toBe("trabalhadores_referencia_de_outra_empresa");
    }
    expect(await com("negocio", minha.negocio)).toBe("passou");
    await pool.query("update public.conversations set is_group = true, group_chat_id = 'g@g.us' where id = $1", [minha.conversa]);
    expect(await com("conversa", minha.conversa)).toBe("trabalhadores_alvo_fora");
    await pool.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [minha.contato, e.autor]);
    for (const [tipo, alvo] of [["contato", minha.contato], ["negocio", minha.negocio]] as const) {
      expect(await com(tipo, alvo)).toBe("trabalhadores_alvo_fora");
    }
  });

  it("sem trabalhador escolhido, a equipe decide: o coordenador antes, senão a função do tipo", async () => {
    const e = await abrirEmpresa();
    const quem = async (dados: object) =>
      valor("select trabalhador_id from public.trabalhadores_tarefas where id = $1", [await criar(e, { trabalhador_id: null, ...dados })]);
    expect(await quem({ tipo: "investigar" })).toBe(e.trabalhador);
    const coordenador = await contratar(e.org, { funcoes: ["coordenador"] });
    expect(await quem({ tipo: "investigar" })).toBe(coordenador);
    const contribuidor = await contratar(e.org, { funcoes: ["contribuidor"] });
    expect(await quem({ tipo: "contribuir" })).toBe(contribuidor);
  });
});

describe("Trabalhadores: uma execução por vez", () => {
  it("a segunda espera; o rodízio alterna as empresas e a prioridade vale dentro de cada uma", async () => {
    const [a, b] = [await abrirEmpresa(), await abrirEmpresa()];
    const a1 = await criar(a);
    const urgente = await criar(a, { prioridade: "urgente" });
    const b1 = await criar(b);
    const ordem: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      const t = await reivindicarSempre();
      ordem.push(t.tarefa_id);
      expect(await reivindicar()).toBeNull();
      await entregar(t);
      expect(await encerrar(t)).toBe("concluida");
    }
    expect(ordem).toEqual([urgente, b1, a1]);
    expect(await reivindicar()).toBeNull();
  });

  it("o banco recusa duas rodando, mesmo em empresas diferentes, e rodando sem posse", async () => {
    const [a, b] = [await abrirEmpresa(), await abrirEmpresa()];
    await criar(a);
    const outra = await criar(b);
    await reivindicarSempre();
    const rodar = (extra: string) =>
      erro(pool.query(
        `update public.trabalhadores_execucoes set situacao = 'rodando', iniciada_em = now(), prazo_em = now()${extra}
          where situacao = 'na_fila' and tarefa_id = $1`,
        [outra],
      ));
    expect(await rodar(", posse_id = gen_random_uuid()")).toContain("trabalhadores_execucoes_uma_por_vez");
    expect(await rodar("")).toContain("trabalhadores_execucoes_posse_check");
  });

  it("o limite do dia é de cada trabalhador, o teto soma a empresa, a repetição conta e as outras empresas seguem", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { limite_por_dia: 2 });
    const outro = await contratar(e.org, { limite_por_dia: 2 });
    await criar(e);
    expect(await encerrar(await reivindicarSempre(), "fornecedor_fora")).toBe("falhou");
    expect(await encerrar(await reivindicarSempre(), "sem_saldo")).toBe("falhou");
    const segura = await criar(e);
    expect(await reivindicar()).toBeNull();
    expect(await tarefa(segura)).toBe("na_fila/limite_do_dia");
    // O que um já fez não gasta a vez do outro.
    const doOutro = await criar(e, { trabalhador_id: outro });
    const vez = await reivindicarSempre();
    expect(vez.tarefa_id).toBe(doOutro);
    await encerrar(vez, "sem_saldo");
    // O teto da empresa soma os dois.
    await criar(e, { trabalhador_id: outro });
    await pool.query(`update public.organizations set settings = jsonb_set(settings, '{trabalhadores,execucoes_por_dia}', '3') where id = $1`, [e.org]);
    expect(await reivindicar()).toBeNull();
    const b = await criar(await abrirEmpresa());
    const t = await reivindicarSempre();
    expect(t.tarefa_id).toBe(b);
    await encerrar(t, "sem_saldo");
    // Ontem, no dia civil da empresa.
    await pool.query(
      `update public.trabalhadores_execucoes set iniciada_em =
         public.fn_dia_civil_da_organizacao($1, now())::timestamp at time zone 'America/Sao_Paulo' - interval '1 second'
       where organization_id = $1 and iniciada_em is not null`, [e.org]);
    expect((await reivindicarSempre()).organization_id).toBe(e.org);
  });

  it("só reivindica o programa e a modalidade pedidos, com a conta da empresa conectada", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { programa: "claude_code", modalidade: "conta" });
    await criar(e);
    expect(await reivindicar()).toBeNull();
    expect(await reivindicar("claude_code", "conta")).toBeNull();
    const conta = await ligarConta(e);
    await pool.query("update public.trabalhadores_contas set situacao = 'vencida' where id = $1", [conta]);
    expect(await reivindicar("claude_code", "conta")).toBeNull();
    await pool.query("update public.trabalhadores_contas set situacao = 'conectada' where id = $1", [conta]);
    expect(await reivindicar("codex", "conta")).toBeNull();
    expect(await reivindicar("claude_code", "conta")).toMatchObject({ organization_id: e.org, conta_id: conta });
  });

  it("a conta conectada de um programa é de uma empresa só", async () => {
    const [a, b] = [await abrirEmpresa(), await abrirEmpresa()];
    const conectar = (e: Empresa, situacao: string) =>
      erro(pool.query(
        `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao) values ($1, $2, 'codex', 'conta', $3)`,
        [e.org, e.autor, situacao]));
    expect(await conectar(a, "conectada")).toBe("passou");
    expect(await conectar(b, "conectada")).toContain("trabalhadores_contas_um_login_por_programa");
    expect(await conectar(b, "desconectada")).toBe("passou");
  });

  it("a verba do mês do trabalhador segura a próxima execução com chave", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { programa: "codex", modalidade: "chave", custo_por_mes_centavos: 100 });
    const credencial = await valor<string>(
      `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4)
       values ($1, 'openai', 'Chave fictícia', '\\x00', '\\x00', '\\x00', '0000') returning id`, [e.org]);
    await pool.query(
      `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, credential_id, situacao)
       values ($1, $2, 'codex', 'chave', $3, 'conectada')`, [e.org, e.autor, credencial]);
    await criar(e);
    await criar(e);
    const t = (await reivindicar("codex", "chave"))!;
    await entregar(t);
    await encerrar(t, null, { custo_microdolares: 1_000_000 });
    expect(await reivindicar("codex", "chave")).toBeNull();
    await pool.query("update public.trabalhadores_equipe set custo_por_mes_centavos = 200 where id = $1", [e.trabalhador]);
    expect(await reivindicar("codex", "chave")).not.toBeNull();
  });
});

describe("Trabalhadores: prazo, posse e encerramento", () => {
  it("dez sinais não mudam o prazo; depois dele a ordem é parar", async () => {
    await criar(await abrirEmpresa());
    const t = await reivindicarSempre();
    const prazo = () => valor<Date>("select prazo_em from public.trabalhadores_execucoes where id = $1", [t.execucao_id]);
    const antes = await prazo();
    for (let n = 0; n < 10; n += 1) expect(await sinal(t)).toBe("continue");
    expect(await prazo()).toEqual(antes);
    await vencer(t);
    expect(await sinal(t)).toBe("pare");
  });

  it("posse errada não faz nada; execução que não existe manda parar", async () => {
    await criar(await abrirEmpresa());
    const t = await reivindicarSempre();
    const falsa = { ...t, posse_id: randomUUID() };
    expect([await sinal(falsa, { entrada: 9 }), await encerrar(falsa)]).toEqual(["pare", "posse_perdida"]);
    expect(await execucoes(t.tarefa_id)).toEqual(["rodando"]);
    expect(await valor("select entrada::int from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe(0);
    const nada = { ...t, execucao_id: randomUUID() };
    expect([await sinal(nada), await encerrar(nada)]).toEqual(["pare", "posse_perdida"]);
  });

  it.each([
    ["desligada", "update public.organizations set settings = '{}' where id = $1"],
    ["suspensa", "update public.organizations set status = 'suspended', suspended_at = now() where id = $1"],
  ])("empresa %s: o próximo sinal manda parar e a tarefa é cancelada", async (_nome, comando) => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    await pool.query(comando, [e.org]);
    expect(await sinal(t)).toBe("pare");
    expect(await encerrar(t)).toBe("cancelada");
    expect(await tarefa(id)).toBe("cancelada/empresa_desligada");
  });

  it("quem diz que terminou bem é o que ficou gravado", async () => {
    const e = await abrirEmpresa();
    const vazia = await criar(e);
    expect(await encerrar(await reivindicarSempre())).toBe("falhou");
    expect(await tarefa(vazia)).toBe("falhou/sem_entrega");
    const id = await criar(e);
    const t = await reivindicarSempre();
    await entregar(t);
    expect(await encerrar(t, "erro_do_programa")).toBe("concluida");
    expect(await tarefa(id)).toBe("concluida");
    // Estado final não muda, e repetir devolve o que ficou.
    expect([await encerrar(t, "sem_login"), await sinal(t), await varrer()]).toEqual(["concluida", "pare", 0]);
    expect(await execucoes(id)).toEqual(["concluida"]);
  });

  it("falha passageira ganha uma repetição só, com o ponto guardado; as outras, nenhuma", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const primeira = await reivindicarSempre();
    const token = await credenciar(e, primeira);
    await pool.query("select public.fn_trabalhadores_guardar_ponto($1, $2, $3)", [primeira.execucao_id, token, '{"lidas": 3}']);
    expect(await encerrar(primeira, "fornecedor_fora")).toBe("falhou");
    expect(await revogado(token)).toBe(true);
    expect(await tarefa(id)).toBe("na_fila");
    const segunda = await reivindicarSempre();
    expect(segunda).toMatchObject({ tentativa: 2, ponto: { lidas: 3 }, continua_de: primeira.execucao_id });
    expect(await encerrar(segunda, "executor_caiu")).toBe("falhou");
    expect(await execucoes(id)).toEqual(["falhou/fornecedor_fora", "falhou/executor_caiu"]);
    expect(await tarefa(id)).toBe("falhou/executor_caiu");
    const outra = await criar(e);
    await encerrar(await reivindicarSempre(), "Uma frase com o nome de alguém");
    expect(await tarefa(outra)).toBe("falhou/erro_do_programa");
  });

  it("executor caiu: a vaga só volta depois do prazo mais dois minutos, e a tarefa retoma", async () => {
    const id = await criar(await abrirEmpresa());
    const t = await reivindicarSempre();
    await vencer(t, "10 minutes", "1 minute");
    expect([await varrer(), await reivindicar()]).toEqual([0, null]);
    await vencer(t, "10 minutes");
    expect(await varrer()).toBe(1);
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "na_fila"]);
    const retomada = await reivindicarSempre();
    expect(retomada.continua_de).toBe(t.execucao_id);
    // O executor antigo volta: já não manda em nada.
    expect([await sinal(t), await encerrar(t)]).toEqual(["pare", "falhou"]);
    expect(await execucoes(id)).toEqual(["falhou/executor_caiu", "rodando"]);
    await vencer(retomada, "10 minutes");
    await varrer();
    expect(await tarefa(id)).toBe("falhou/executor_caiu");
    expect(await reivindicar()).toBeNull();
  });

  it("prazo esgotado vence qualquer motivo, no encerrar e no varrer", async () => {
    const e = await abrirEmpresa();
    const [um, dois] = [await criar(e), await criar(e)];
    const t = await reivindicarSempre();
    await vencer(t);
    expect(await encerrar(t, "fornecedor_fora")).toBe("falhou");
    expect(await tarefa(um)).toBe("falhou/prazo_esgotado");
    await vencer(await reivindicarSempre());
    await varrer();
    expect(await tarefa(dois)).toBe("falhou/prazo_esgotado");
  });

  it("na fila há mais de sete dias, ou de autor que perdeu o acesso: cancelada", async () => {
    const e = await abrirEmpresa();
    const velha = await criar(e);
    await pool.query("update public.trabalhadores_execucoes set created_at = now() - interval '7 days 1 minute' where tarefa_id = $1", [velha]);
    expect(await reivindicar()).toBeNull();
    const outroAutor = await membro(e.org);
    const orfa = await criar({ ...e, autor: outroAutor });
    await pool.query("update public.user_organizations set role = 'agent' where user_id = $1", [outroAutor]);
    expect(await reivindicar()).toBeNull();
    expect(await varrer()).toBe(2);
    expect([await tarefa(velha), await tarefa(orfa)]).toEqual(["cancelada/esperou_demais", "cancelada/autor_sem_acesso"]);
  });

  it("o consumo é o acumulado, e a verba da execução corta quem usa chave", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { custo_por_execucao_centavos: 50 });
    const id = await criar(e);
    const t = await reivindicarSempre();
    const uso = { entrada: 10, entrada_em_cache: 5, saida: 2, custo_microdolares: 499_999 };
    expect([await sinal(t, uso), await sinal(t, uso)]).toEqual(["continue", "continue"]);
    const somar = (custo: number) =>
      valor("select public.fn_trabalhadores_somar_uso($1, $2, $3)", [t.execucao_id, t.posse_id, JSON.stringify({ saida: 1, custo_microdolares: custo })]);
    expect(await somar(1)).toBe("pare");
    expect(await encerrar(t)).toBe("falhou");
    expect(await tarefa(id)).toBe("falhou/limite_de_verba");
    expect(await linhas(
      `select e.entrada::int, e.saida::int, t.gasto_microdolares::int as gasto from public.trabalhadores_execucoes e
         join public.trabalhadores_tarefas t on t.id = e.tarefa_id where t.id = $1`, [id])).toEqual([{ entrada: 10, saida: 3, gasto: 500_000 }]);
  });

  it("custo desconhecido fica nulo, nunca zero", async () => {
    await criar(await abrirEmpresa());
    const t = await reivindicarSempre();
    await sinal(t, { entrada: 1, custo_microdolares: null });
    expect(await valor("select custo_microdolares from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBeNull();
  });
});

describe("Trabalhadores: pausar, retomar, cancelar e atribuir", () => {
  it("pausar e retomar, na fila e rodando", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    expect(await mudar(e, id, "pausar")).toBe("pausada");
    expect(await reivindicar()).toBeNull();
    expect(await mudar(e, id, "retomar")).toBe("na_fila");
    const t = await reivindicarSempre();
    expect(await mudar(e, id, "pausar")).toBe("pausada");
    expect(await erro(mudar(e, id, "retomar"))).toBe("trabalhadores_ainda_parando");
    expect([await sinal(t), await encerrar(t)]).toEqual(["pare", "cancelada"]);
    expect(await tarefa(id)).toBe("pausada");
    expect(await mudar(e, id, "retomar")).toBe("na_fila");
  });

  it("cancelar a mãe com a filha rodando: desce por tudo, revoga o token e solta a vaga", async () => {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const daMae = await reivindicarSempre();
    const filha = await criar(e, { tarefa_mae_id: mae, execucao_mae_id: daMae.execucao_id });
    const outra = await criar(e, { tarefa_mae_id: mae, execucao_mae_id: daMae.execucao_id, depende_de: [filha] });
    expect(await encerrar(daMae)).toBe("concluida");
    expect(await tarefa(mae)).toBe("bloqueada");
    const daFilha = await reivindicarSempre();
    expect(daFilha.tarefa_id).toBe(filha);
    const token = await credenciar(e, daFilha);
    const proposta = await propor(daFilha, 2);
    expect(await mudar(e, mae, "cancelar")).toBe("cancelada");
    expect([await tarefa(mae), await tarefa(filha), await tarefa(outra)]).toEqual([
      "cancelada/cancelada_pela_pessoa", "cancelada/tarefa_mae_cancelada", "cancelada/tarefa_mae_cancelada",
    ]);
    expect(await execucoes(filha)).toEqual(["parando/tarefa_mae_cancelada"]);
    expect(await revogado(token)).toBe(true);
    expect(await chamar(e, daFilha, token)).toEqual({ ok: false, motivo: "execucao_encerrada" });
    expect(await linhas("select situacao, motivo from public.trabalhadores_itens where proposta_id = $1", [proposta])).toEqual(
      Array.from({ length: 2 }, () => ({ situacao: "pulado", motivo: "tarefa_cancelada" })));
    expect(await valor("select situacao from public.trabalhadores_propostas where id = $1", [proposta])).toBe("vencida");
    // A vaga continua ocupada até o executor parar; depois volta, e nada renasce.
    expect(await reivindicar()).toBeNull();
    expect(await sinal(daFilha)).toBe("pare");
    await encerrar(daFilha);
    expect(await reivindicar()).toBeNull();
    expect(await valor("select count(*)::int from public.trabalhadores_execucoes where situacao in ('na_fila', 'rodando', 'parando')")).toBe(0);
    expect(await erro(mudar(e, mae, "cancelar"))).toBe("trabalhadores_tarefa_encerrada");
  });

  it("atribuir troca de mão fora da execução; ação desconhecida e autor sem acesso são recusados", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const outro = await contratar(e.org);
    expect(await mudar(e, id, `atribuir:${outro}`)).toBe("na_fila");
    expect(await erro(mudar(e, id, `atribuir:${(await abrirEmpresa()).trabalhador}`))).toBe("trabalhadores_trabalhador_indisponivel");
    await reivindicarSempre();
    expect(await erro(mudar(e, id, `atribuir:${e.trabalhador}`))).toBe("trabalhadores_em_execucao");
    expect(await erro(mudar(e, id, "apagar"))).toBe("trabalhadores_acao_invalida");
    expect(await erro(mudar({ ...e, autor: await membro(e.org, "agent") }, id, "cancelar"))).toBe("trabalhadores_autor_sem_acesso");
    expect(await erro(mudar(await abrirEmpresa(), id, "cancelar"))).toBe("trabalhadores_tarefa_inexistente");
  });
});

describe("Trabalhadores: entregar e cancelar ao mesmo tempo, em duas conexões", () => {
  const ENTREGA = `insert into public.trabalhadores_entregas (organization_id, tarefa_id, execucao_id, tipo, titulo, resumo, conteudo)
    values ($1, $2, $3, 'texto', 'Entrega fictícia', 'Resumo fictício', '{"texto": "fictício"}')`;
  const CANCELA = "select public.fn_trabalhadores_mudar($1, $2, 'cancelar', $3)";
  /** O primeiro faz e segura; o segundo chega e espera por ele; o primeiro confirma. Devolve como acabou o segundo. */
  async function disputar(primeiro: [string, unknown[]], segundo: [string, unknown[]]): Promise<string> {
    const [um, dois] = [await pool.connect(), await pool.connect()];
    try {
      await um.query("begin");
      await um.query(...primeiro);
      const pid = (await dois.query("select pg_backend_pid() as pid")).rows[0].pid as number;
      const fim = dois.query(...segundo).then(() => "passou", (e: Error) => e.message);
      await vi.waitFor(async () => expect(await valor("select cardinality(pg_blocking_pids($1))", [pid])).toBe(1), { timeout: 10_000 });
      await um.query("commit");
      return await fim;
    } finally {
      // Um caso que falha no meio não deixa a trava para o seguinte.
      await um.query("rollback");
      um.release();
      dois.release();
    }
  }
  const comExecucao = async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    const entregas = () => valor<number>("select count(*)::int from public.trabalhadores_entregas where tarefa_id = $1", [id]);
    return { id, t, entregas, entrega: [ENTREGA, [e.org, id, t.execucao_id]] as [string, unknown[]], cancela: [CANCELA, [e.org, id, e.autor]] as [string, unknown[]] };
  };

  it("quem cancela chega primeiro: a entrega espera e é recusada", async () => {
    const { id, t, entregas, entrega, cancela } = await comExecucao();
    expect(await disputar(cancela, entrega)).toBe("trabalhadores_execucao_encerrada");
    await encerrar(t);
    expect([await entregas(), await tarefa(id)]).toEqual([0, "cancelada/cancelada_pela_pessoa"]);
  });

  it("a entrega chega primeiro: quem cancela espera, ela fica guardada e a tarefa sai cancelada", async () => {
    const { id, t, entregas, entrega, cancela } = await comExecucao();
    expect(await disputar(entrega, cancela)).toBe("passou");
    await encerrar(t);
    expect([await entregas(), await tarefa(id)]).toEqual([1, "cancelada/cancelada_pela_pessoa"]);
  });
});

describe("Trabalhadores: a filha nunca tem mais que a mãe", () => {
  const delegar = (e: Empresa, t: Trabalho, dados = {}) =>
    criar(e, { tarefa_mae_id: t.tarefa_id, execucao_mae_id: t.execucao_id, ...dados });

  it("ferramentas, autonomia, verba e mandato", async () => {
    const e = await abrirEmpresa();
    const mandato = { operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: "2099-01-01T00:00:00Z" };
    // Autorização antes, só de uma pessoa na tela: nem por token, nem por rotina.
    for (const origem of ["api", "rotina"]) expect(await erro(criar(e, { origem, mandato }))).toBe("trabalhadores_mandato_so_da_pessoa");
    await criar(e, { ferramentas: ["a", "b"], autonomia: 3, verba_centavos: 100, mandato });
    const t = await reivindicarSempre();
    const filha = (dados: object) => delegar(e, t, { verba_centavos: 10, ...dados });
    expect(await erro(filha({ ferramentas: ["a", "c"] }))).toBe("trabalhadores_ferramenta_fora_da_mae");
    expect(await erro(filha({ autonomia: 4 }))).toBe("trabalhadores_autonomia_maior_que_a_da_mae");
    expect(await erro(filha({ mandato: { ...mandato, max_itens: 6 } }))).toBe("trabalhadores_mandato_so_da_pessoa");
    expect(await erro(filha({ verba_centavos: 101 }))).toBe("trabalhadores_verba_maior_que_a_da_mae");
    expect(await erro(delegar(e, t))).toBe("trabalhadores_verba_obrigatoria");
    const herdeira = await filha({ verba_centavos: 60 });
    expect(await linhas("select ferramentas, autonomia, mandato, profundidade, origem from public.trabalhadores_tarefas where id = $1", [herdeira]))
      .toEqual([{ ferramentas: ["a", "b"], autonomia: 3, mandato, profundidade: 1, origem: "trabalhador" }]);
    // A soma das filhas também cabe na verba da mãe.
    expect(await erro(filha({ verba_centavos: 41 }))).toBe("trabalhadores_verba_maior_que_a_da_mae");
    expect(await erro(filha({ verba_centavos: 40 }))).toBe("passou");
  });

  it("sem limite escrito na tarefa, vale o do trabalhador que delega", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { autonomia: 2 });
    await criar(e, { autonomia: 4 });
    const t = await reivindicarSempre();
    expect(await erro(delegar(e, t, { autonomia: 3 }))).toBe("trabalhadores_autonomia_maior_que_a_da_mae");
    const filha = await delegar(e, t);
    expect(await valor("select autonomia from public.trabalhadores_tarefas where id = $1", [filha])).toBe(2);
  });

  it("no máximo doze filhas e três níveis, e só enquanto a mãe roda", async () => {
    const e = await abrirEmpresa();
    await criar(e);
    const t = await reivindicarSempre();
    for (let n = 0; n < 12; n += 1) await delegar(e, t);
    expect(await erro(delegar(e, t))).toBe("trabalhadores_filhas_demais");
    let nivel = (await linhas<{ id: string }>("select id from public.trabalhadores_tarefas where tarefa_mae_id = $1 limit 1", [t.tarefa_id]))[0]!.id;
    for (let n = 0; n < 2; n += 1) nivel = await criar(e, { tarefa_mae_id: nivel });
    expect(await erro(criar(e, { tarefa_mae_id: nivel }))).toBe("trabalhadores_profundidade_maxima");
    await encerrar(t);
    expect(await erro(delegar(e, t))).toBe("trabalhadores_execucao_encerrada");
  });

  it("a mãe espera as filhas, acorda quando a última termina e conclui", async () => {
    const e = await abrirEmpresa();
    const mae = await criar(e);
    const t = await reivindicarSempre();
    await delegar(e, t);
    await delegar(e, t);
    expect(await encerrar(t)).toBe("concluida");
    for (const depois of ["bloqueada", "na_fila"]) {
      const filha = await reivindicarSempre();
      await entregar(filha);
      await encerrar(filha);
      expect(await tarefa(mae)).toBe(depois);
    }
    const volta = await reivindicarSempre();
    expect(volta).toMatchObject({ tarefa_id: mae, continua_de: t.execucao_id });
    await entregar(volta);
    await encerrar(volta);
    expect(await tarefa(mae)).toBe("concluida");
  });
});

describe("Trabalhadores: dependências", () => {
  it("concluir libera; falhar deixa bloqueada com o motivo, e a pessoa pode seguir sem ela", async () => {
    const e = await abrirEmpresa();
    const a = await criar(e);
    const b = await criar(e, { depende_de: [a] });
    const c = await criar(e, { depende_de: [b] });
    expect([await tarefa(b), await execucoes(b)]).toEqual(["bloqueada", []]);
    const ta = await reivindicarSempre();
    await entregar(ta);
    await encerrar(ta);
    expect(await tarefa(b)).toBe("na_fila");
    expect(await tarefa(c)).toBe("bloqueada");
    await encerrar(await reivindicarSempre(), "sem_login");
    expect(await tarefa(c)).toBe("bloqueada/dependencia_falhou");
    expect(await eventos(c)).toEqual(["tarefa_criada", "tarefa_bloqueada", "tarefa_bloqueada"]);
    expect(await tarefa(await criar(e, { depende_de: [b] }))).toBe("bloqueada/dependencia_falhou");
    expect(await mudar(e, c, "retomar")).toBe("na_fila");
  });

  it("ciclo, dependência de si mesma e da mãe são recusados", async () => {
    const e = await abrirEmpresa();
    const a = await criar(e);
    const b = await criar(e, { depende_de: [a] });
    const c = await criar(e, { depende_de: [b] });
    const filha = await criar(e, { tarefa_mae_id: c });
    const depender = (tarefaId: string, de: string) =>
      erro(pool.query("insert into public.trabalhadores_dependencias (organization_id, tarefa_id, depende_de_id) values ($1, $2, $3)", [e.org, tarefaId, de]));
    for (const [x, y] of [[a, a], [a, b], [a, c], [filha, c], [a, filha]] as const) {
      // A última fecha o círculo pela mãe: `c` espera a filha, e `a` está antes de `c`.
      if (x === a && y === filha) expect(await depender(filha, a)).toBe("passou");
      else expect(await depender(x, y)).toBe("trabalhadores_dependencia_em_ciclo");
    }
    expect(await depender(a, filha)).toBe("trabalhadores_dependencia_em_ciclo");
    expect(await depender(a, c)).toBe("trabalhadores_dependencia_em_ciclo");
  });
});

describe("Trabalhadores: perguntas e respostas", () => {
  it("a pergunta espera a pessoa, e a resposta acorda com o ponto guardado", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    await perguntar(e, t);
    expect(await encerrar(t)).toBe("concluida");
    expect(await tarefa(id)).toBe("aguardando_resposta");
    await comentar(e, id, "comentario");
    expect(await tarefa(id)).toBe("aguardando_resposta");
    await comentar(e, id, "resposta");
    expect(await tarefa(id)).toBe("na_fila");
    // Outro pedido junta com a execução que já está na fila.
    await comentar(e, id, "pedido_de_ajuste");
    expect(await execucoes(id)).toEqual(["concluida", "na_fila"]);
    const volta = await reivindicarSempre();
    expect(volta.continua_de).toBe(t.execucao_id);
    await entregar(volta);
    await encerrar(volta);
    expect(await tarefa(id)).toBe("concluida");
  });

  it("resposta dada enquanto ela ainda roda não se perde", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    await perguntar(e, t);
    await comentar(e, id, "resposta");
    expect(await encerrar(t)).toBe("concluida");
    expect(await tarefa(id)).toBe("na_fila");
  });

  it("cada um só fala pelo que é", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const t = await reivindicarSempre();
    expect(await erro(comentar(e, id, "pergunta"))).toBe("trabalhadores_comentario_invalido");
    expect(await erro(comentar(e, id, "resposta"))).toBe("trabalhadores_pergunta_inexistente");
    expect(await erro(comentar(e, id, "comentario", " "))).toBe("trabalhadores_texto_vazio");
    expect(await erro(comentar({ ...e, autor: await membro(e.org, "agent") }, id, "comentario"))).toBe("trabalhadores_autor_sem_acesso");
    const comoTrabalhador = (tipo: string, trabalhador: string) =>
      erro(valor("select public.fn_trabalhadores_comentar($1, $2, $3, 'x', null, $4, $5, null)", [e.org, id, tipo, trabalhador, t.execucao_id]));
    expect(await comoTrabalhador("resposta", e.trabalhador)).toBe("trabalhadores_comentario_invalido");
    expect(await comoTrabalhador("comentario", await contratar(e.org))).toBe("trabalhadores_comentario_invalido");
    expect(await comoTrabalhador("comentario", e.trabalhador)).toBe("passou");
  });
});

describe("Trabalhadores: a porta das ferramentas", () => {
  it("abre com tudo certo, conta a chamada e recusa cada coisa errada pelo motivo dela", async () => {
    const e = await abrirEmpresa("America/Sao_Paulo", { autonomia: 3, chamadas_por_execucao: 20 });
    await criar(e, { autonomia: 2 });
    const t = await reivindicarSempre();
    const semNada = await chamar(e, t, null);
    expect(semNada.motivo).toBe("token_invalido");
    const token = await credenciar(e, t);
    expect(await chamar(e, t, token)).toMatchObject({ ok: true, papel: "manager", autonomia: 2 });
    expect((await chamar(e, t, randomUUID())).motivo).toBe("token_invalido");
    expect((await chamar(e, t, token, "outra")).motivo).toBe("ferramenta_nao_permitida");
    expect((await chamar({ ...e, org: (await abrirEmpresa()).org }, t, token)).motivo).toBe("execucao_encerrada");
    expect(await valor("select chamadas from public.trabalhadores_execucoes where id = $1", [t.execucao_id])).toBe(1);
    const com = async (comando: string, volta: string, id: string) => {
      await pool.query(comando, [id]);
      const { motivo } = await chamar(e, t, token);
      await pool.query(volta, [id]);
      return motivo;
    };
    expect(await com("update public.trabalhadores_execucoes set chamadas = 20 where id = $1", "update public.trabalhadores_execucoes set chamadas = 1 where id = $1", t.execucao_id))
      .toBe("limite_de_chamadas");
    expect(await com("update public.trabalhadores_execucoes set ferramentas = null where id = $1", "update public.trabalhadores_execucoes set ferramentas = '{trabalho_ver}' where id = $1", t.execucao_id))
      .toBe("ferramenta_nao_permitida");
    expect(await com("update public.user_organizations set role = 'agent' where user_id = $1", "update public.user_organizations set role = 'manager' where user_id = $1", e.autor))
      .toBe("autor_sem_acesso");
    expect(await com("update public.organizations set settings = '{}' where id = $1", `update public.organizations set settings = '{"trabalhadores": {"ativa": true}}' where id = $1`, e.org))
      .toBe("empresa_desligada");
    await vencer(t);
    expect((await chamar(e, t, token)).motivo).toBe("prazo_esgotado");
    await encerrar(t);
    expect((await chamar(e, t, token)).motivo).toBe("execucao_encerrada");
  });

  it("o ponto guardado só entra com a execução viva e o token dela", async () => {
    const e = await abrirEmpresa();
    await criar(e);
    const t = await reivindicarSempre();
    const token = await credenciar(e, t);
    const guardar = (quem: string, ponto: unknown) =>
      erro(valor("select public.fn_trabalhadores_guardar_ponto($1, $2, $3)", [t.execucao_id, quem, JSON.stringify(ponto)]));
    expect(await guardar(randomUUID(), {})).toBe("trabalhadores_execucao_encerrada");
    expect(await guardar(token, "texto")).toBe("trabalhadores_ponto_invalido");
    expect(await guardar(token, { x: "a".repeat(70_000) })).toBe("trabalhadores_ponto_invalido");
    expect(await guardar(token, { x: 1 })).toBe("passou");
    await encerrar(t);
    expect(await guardar(token, { x: 2 })).toBe("trabalhadores_execucao_encerrada");
  });
});

describe("Trabalhadores: registro", () => {
  it("evento só aceita código, id e contagem", async () => {
    const e = await abrirEmpresa();
    const id = await criar(e);
    const gravar = (dados: object) =>
      erro(valor("select public.fn_trabalhadores_evento($1, $2, null, 'aviso', 'servidor', null, $3)", [e.org, id, JSON.stringify(dados)]));
    expect(await gravar({ motivo: "sem_login", total: 3, id: randomUUID() })).toBe("passou");
    expect(await gravar({ motivo: "A cliente Maria reclamou" })).toContain("trabalhadores_eventos_sem_texto_check");
    expect(await gravar({ a: { b: ["duas palavras"] } })).toContain("trabalhadores_eventos_sem_texto_check");
    expect(await erro(valor("select public.fn_trabalhadores_evento($1, $2, null, 'aviso', 'servidor', null, '{}')", [e.org, randomUUID()])))
      .toBe("trabalhadores_tarefa_inexistente");
  });

  it("mudar o que orienta o trabalhador guarda uma versão; mudar o nome ou a situação, não", async () => {
    const e = await abrirEmpresa();
    const alterar = (campo: string, novo: unknown) =>
      pool.query(`update public.trabalhadores_equipe set ${campo} = $2, alterada_por = $3 where id = $1`, [e.trabalhador, novo, e.autor]);
    await alterar("nome", "Bia");
    await alterar("situacao", "pausado");
    await alterar("missao", "Missão fictícia");
    await alterar("limite_por_dia", 3);
    expect(await linhas("select numero, autor, conteudo ->> 'missao' as missao from public.trabalhadores_equipe_revisoes where trabalhador_id = $1 order by numero", [e.trabalhador]))
      .toEqual([
        { numero: 1, autor: null, missao: null },
        { numero: 2, autor: e.autor, missao: "Missão fictícia" },
        { numero: 3, autor: e.autor, missao: "Missão fictícia" },
      ]);
    expect(await valor("select revisao from public.trabalhadores_equipe where id = $1", [e.trabalhador])).toBe(3);
  });

  it("nenhuma função do módulo é da sessão, e as internas não são nem do servidor", async () => {
    const abertas = await linhas<{ nome: string }>(
      `select p.proname as nome from pg_proc p, unnest(array['anon', 'authenticated']) papel
        where p.proname like '%trabalhadores%' and has_function_privilege(papel, p.oid, 'execute')`);
    expect(abertas).toEqual([]);
    const internas = await linhas<{ nome: string }>(
      `select p.proname as nome from pg_proc p where p.proname like '%trabalhadores%' and p.prorettype <> 'trigger'::regtype
          and not has_function_privilege('service_role', p.oid, 'execute') order by 1`);
    expect(internas.map((l) => l.nome.replace("fn_trabalhadores_", ""))).toEqual([
      "alvo_recusado", "arvore", "assentar", "cancelar", "casos", "comprometido", "conferir_responsaveis", "conferir_titular", "conferir_verba", "copias", "dependencia", "encerrar_tarefa", "enfileirar",
      "entregou", "fechar", "fechar_proposta", "fichas", "filhas_abertas", "gasto_do_mes", "gravar_uso", "ligacoes", "limite_apagado", "login_vencido", "papel", "pedido_novo", "pendencia", "pessoa_entrou", "por_negocio", "quem_decidiu", "raizes_acima", "recebem", "redigir_casos", "redigir_copias", "refazer_limpeza", "responsaveis", "rodar_rotina", "so_o_teste", "soltar_copias", "teste_pedido", "teto", "travar",
    ]);
    const gatilhos = await valor(
      `select count(*)::int from pg_proc where proname like '%trabalhadores%' and prorettype = 'trigger'::regtype
          and has_function_privilege('service_role', oid, 'execute')`);
    expect(gatilhos).toBe(0);
  });
});
