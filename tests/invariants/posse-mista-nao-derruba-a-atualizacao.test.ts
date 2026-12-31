/**
 * POSSE MISTURADA EM `public` NÃO DERRUBA A ATUALIZAÇÃO (issue #5537).
 *
 * ── O relato, na forma mínima ───────────────────────────────────────────────
 *
 * Numa instalação com Supabase próprio, o banco foi montado pela conexão do app (`postgres`) e
 * DEPOIS o operador declarou `SUPABASE_DB_ADMIN_URL` (`supabase_admin`) — que é o caminho que o
 * próprio `update.sh` recomenda quando o schema acusa `permission denied`. A partir daí a DDL do
 * kit passou a correr como `supabase_admin`: toda tabela NOVA nasce com esse dono, enquanto as
 * funções antigas continuam com dono `postgres` (`create or replace` NÃO troca o dono).
 *
 * `fn_financeiro_provisionar()` é `security definer` — logo executa como `postgres` — e faz
 * `drop`/`create policy` nas tabelas. Numa tabela de `supabase_admin` o Postgres responde
 * `must be owner of table contact_identities`; o módulo é suspenso por
 * `fn_reaplicar_modulos_instalados()` sem aviso e, da 1.123 em diante, a conferência de módulos
 * barra TODA atualização.
 *
 * Este arquivo mede as duas metades:
 *   1. o cenário REPROVA sem a varredura — uma função de dono `dono_velho` fazendo `drop`/`create
 *      policy` numa tabela de `dono_novo` estoura com `must be owner`. Sem esta metade, um banco
 *      onde a varredura fosse simplesmente um `select 1` ficaria verde;
 *   2. `public.fn_normalizar_posse_do_public()` alinha o dono das relações ao alvo MEDIDO e o
 *      mesmo cenário PASSA — inclusive sobre as ~120 tabelas do schema, não só sobre a de teste;
 *   3. rodar a varredura de novo move ZERO (idempotência), que é o que permite chamá-la em toda
 *      atualização;
 *   4. FUNÇÕES não são movidas de propósito: o dono da função é a âncora do `create or replace` e
 *      trocá-lo mudaria a identidade em que centenas de `security definer` correm.
 *
 * Roda no banco efêmero de `scripts/test-db.sh` (baseline aplicado, um banco por arquivo), então
 * as três tabelas/roles que este arquivo cria não vazam para nenhum outro.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const DONO_NOVO = "dono_novo_5537";
const DONO_VELHO = "dono_velho_5537";
const TABELA = "propriedade_do_dono_novo_5537";

/** Cria os dois papéis e a tabela do "dono novo", com uma policy sentinela que não pode sumir. */
function cenario(): void {
  sql(`
    do $f$ begin
      if not exists (select 1 from pg_roles where rolname = '${DONO_NOVO}') then
        create role ${DONO_NOVO} nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = '${DONO_VELHO}') then
        create role ${DONO_VELHO} nologin;
      end if;
    end $f$;
    -- O alvo de um 'alter … owner' precisa de CREATE no schema, como qualquer dono de tabela.
    grant create, usage on schema public to ${DONO_NOVO}, ${DONO_VELHO};

    drop table if exists public.${TABELA};
    create table public.${TABELA} (
      id uuid primary key default gen_random_uuid(),
      organization_id uuid,
      nome text
    );
    alter table public.${TABELA} enable row level security;
    grant insert, update, delete on public.${TABELA} to authenticated;
    drop policy if exists sentinela_5537 on public.${TABELA};
    create policy sentinela_5537 on public.${TABELA} for select using (true);

    -- A tabela nasce do "dono novo" (o applier da SUPABASE_DB_ADMIN_URL)…
    alter table public.${TABELA} owner to ${DONO_NOVO};

    -- …e a função continua do "dono velho" — é o que o create or replace faz com toda função
    -- que já existia antes de a ADMIN_URL entrar. O corpo repete o DDL da cadeia da provisionadora:
    -- drop/create policy na tabela, e a varredura das travas do suporte.
    drop function if exists public.fn_sonda_posse_5537();
    create function public.fn_sonda_posse_5537() returns void
      language plpgsql security definer set search_path = public, pg_temp
      as $b$
      begin
        drop policy if exists sentinela_5537 on public.${TABELA};
        create policy sentinela_5537 on public.${TABELA} for select using (true);
        perform public.fn_aplicar_travas_de_suporte();
      end $b$;
    -- O EXECUTE da varredura foi revogado de todos os papéis (só o dono das tabelas a chama); o
    -- papel do dono velho recebe o mínimo para o cenário correr como em produção.
    grant execute on function public.fn_aplicar_travas_de_suporte() to ${DONO_VELHO};
    grant execute on function public.fn_support_write_allowed(uuid) to ${DONO_VELHO};
    alter function public.fn_sonda_posse_5537() owner to ${DONO_VELHO};
  `);
}

function donoDe(tabela: string): string {
  return sql(`select pg_get_userbyid(c.relowner) from pg_class c
               join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname = '${tabela}';`).split("\n").pop() ?? "";
}

function donoDaFuncao(nome: string): string {
  return sql(`select pg_get_userbyid(p.proowner) from pg_proc p
               join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = '${nome}';`).split("\n").pop() ?? "";
}

describe("posse misturada de public não derruba a atualização (#5537)", () => {
  it("o cenário do relato: função do dono velho mexendo em tabela do dono novo falha", () => {
    cenario();
    expect(donoDe(TABELA)).toBe(DONO_NOVO);
    expect(donoDaFuncao("fn_sonda_posse_5537")).toBe(DONO_VELHO);
    expect(
      () => sql("select public.fn_sonda_posse_5537();"),
      "a sonda deveria estourar `must be owner`: é essa a falha que suspende o módulo e trava " +
        "a atualização. Se ela passou, o banco do teste não reproduz o relato (o papel da função " +
        "é dono da tabela, ou é superusuário) e o resto deste arquivo mede nada.",
    ).toThrow(/must be owner/);
  });

  it("normalizar a posse alinha TODAS as relações de public ao alvo e o cenário passa", () => {
    const linha = sql(`select relacoes || '|' || recusadas || '|' || dono
                         from public.fn_normalizar_posse_do_public('${DONO_VELHO}');`);
    const [movidas, recusadas, alvo] = linha.split("|");
    expect(alvo).toBe(DONO_VELHO);
    expect(Number(movidas)).toBeGreaterThan(0);
    expect(
      recusadas,
      "a varredura recusou relação: num banco onde ela corre como superusuário (o do teste) " +
        "não há `alter … owner` que o papel não possa fazer.",
    ).toBe("0");
    expect(donoDe(TABELA)).toBe(DONO_VELHO);

    // A MESMA chamada que estourava: agora o dono da função é o dono de TODAS as tabelas.
    expect(() => sql("select public.fn_sonda_posse_5537();")).not.toThrow();

    // E nada foi perdido no caminho: a policy sentinela continua na tabela.
    const sentinela = sql(`select count(*) from pg_policy p
                             join pg_class c on c.oid = p.polrelid
                            where c.relname = '${TABELA}' and p.polname = 'sentinela_5537';`);
    expect(sentinela.split("\n").pop()).toBe("1");
  });

  it("a varredura é idempotente: a segunda passada move zero", () => {
    const linha = sql(`select relacoes || '|' || recusadas
                         from public.fn_normalizar_posse_do_public('${DONO_VELHO}');`);
    expect(
      linha,
      "a segunda passada moveu relação. A varredura roda em TODA atualização (duas vezes no " +
        "baseline): se ela não converge, cada update reescreve o dono do schema inteiro.",
    ).toBe("0|0");
  });

  it("funções não são movidas — o dono da função é a âncora do create or replace", () => {
    expect(
      donoDaFuncao("fn_aplicar_travas_de_suporte"),
      "a varredura mexeu no dono de uma FUNÇÃO. Isso troca a identidade em que toda " +
        "security definer corre (escala ou perde privilégio de uma vez) e não é o que o relato " +
        "pede: alinhada a TABELA, o dono da função deixa de importar.",
    ).toBe("postgres");
  });

  it("o alvo padrão é o dono MAJORITÁRIO das tabelas de public, não um papel escolhido", () => {
    // Depois da normalização acima, o majoritário é o próprio dono velho: a chamada sem argumento
    // tem de concordar com ele — e ser no-op.
    const linha = sql(`select dono || '|' || relacoes from public.fn_normalizar_posse_do_public();`);
    expect(linha).toBe(`${DONO_VELHO}|0`);
  });

  it("tabela com identity recusada é contada, e a sequência dela não aborta a varredura", () => {
    // O caminho `recusadas` com uma tabela que tem identity: o aplicador é membro do dono atual
    // (passa o "must be owner") mas não pode dar a tabela ao alvo, então o `alter table` sai 42501.
    // A sequência da identity, movida sozinha logo depois, o Postgres recusa com 0A000
    // (`cannot change owner of sequence … linked to table`) ANTES de checar privilégio — e a
    // handler só pega insufficient_privilege. Se a varredura tentar a sequência, a atualização cai.
    const aplicador = "aplicador_5546";
    const alheio = "alheio_5546";
    const tabela = "identidade_recusada_5546";
    sql(`
      do $f$ begin
        if not exists (select 1 from pg_roles where rolname = '${aplicador}') then
          create role ${aplicador} nologin;
        end if;
        if not exists (select 1 from pg_roles where rolname = '${alheio}') then
          create role ${alheio} nologin;
        end if;
      end $f$;
      grant ${alheio} to ${aplicador};
      grant create, usage on schema public to ${aplicador}, ${alheio};
      grant execute on function public.fn_normalizar_posse_do_public(text) to ${aplicador};
      drop table if exists public.${tabela};
      create table public.${tabela} (id bigint generated always as identity primary key);
      alter table public.${tabela} owner to ${alheio};
    `);

    let linha = "";
    expect(() => {
      linha = sql(`set role ${aplicador};
                   select relacoes || '|' || recusadas
                     from public.fn_normalizar_posse_do_public('${DONO_VELHO}');`);
    }, "a varredura lançou: a sequência da identity foi tentada sozinha e o 0A000 abortou o DO").not.toThrow();
    // `set role` imprime a etiqueta SET numa linha própria; o retorno é a última.
    const [, recusadas] = (linha.split("\n").pop() ?? "").split("|");
    expect(Number(recusadas)).toBeGreaterThanOrEqual(1);
    expect(donoDe(tabela)).toBe(alheio);

    sql(`drop table public.${tabela};`);
  });

  it("o baseline CHAMA a varredura antes de reaplicar os módulos e de novo no fim", () => {
    // A varredura existir não basta: quem impede a falha em produção é a CHAMADA, e ela precisa
    // estar ANTES de `fn_reaplicar_modulos_instalados()` — é a provisionadora desse passo que faz
    // o DDL que estoura. Sem esta asserção, apagar as duas chamadas do baseline deixaria o arquivo
    // inteiro verde (o resto mede a função, não o caminho que a usa).
    const baseline = readFileSync(join(__dirname, "..", "..", "supabase", "baseline.sql"), "utf8");

    // As duas chamadas, na forma em que estão escritas (a do apêndice guarda o retorno num record
    // para o NOTICE; a do fim do arquivo é um `perform`). Contar a STRING do nome pegaria também a
    // linha do `-- manifest:` e o `comment on function`, e um contador que conta prosa é um gate
    // que se engana sozinho.
    const noApendice = "select * into r from public.fn_normalizar_posse_do_public();";
    const noFim = "perform public.fn_normalizar_posse_do_public();";
    expect(
      baseline.includes(noApendice),
      "o baseline não chama a varredura junto do bloco do apêndice: é essa passada que alinha a " +
        "posse antes de `fn_reaplicar_modulos_instalados()`.",
    ).toBe(true);
    expect(
      baseline.includes(noFim),
      "o baseline não chama a varredura no fim do arquivo: os blocos de apêndice que vêm depois " +
        "criam tabela como quem aplica o schema e o `public` terminaria divergente de novo.",
    ).toBe(true);

    const reaplicar = baseline.indexOf("perform public.fn_reaplicar_modulos_instalados();");
    expect(reaplicar).toBeGreaterThan(-1);
    expect(
      baseline.indexOf(noApendice),
      "a primeira chamada está DEPOIS da reaplicação dos módulos: a provisionadora já teria " +
        "estourado com `must be owner` antes de a posse ser alinhada.",
    ).toBeLessThan(reaplicar);
  });
});
