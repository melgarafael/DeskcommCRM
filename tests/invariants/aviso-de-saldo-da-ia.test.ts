/**
 * A FAIXA DE SALDO DA IA lê o banco do jeito que o self-hoster o tem.
 *
 * `avisosDeSaldoDaIa` (lib/ai/saude-do-saldo.ts) é o coração da faixa do topo
 * do app: uma consulta só sobre `llm_calls`, `job_queue`, credenciais, agentes e
 * vínculos dos últimos 7 dias. O teste do componente usa um fetch falso e a
 * rota só repassa o resultado, então nenhum teste exercitava a consulta contra
 * o schema real. Aqui ela roda no `baseline.sql` (install + update).
 *
 * O caso da OpenAI é o que a triagem do #5312 pegou: a faixa tinha uma lista
 * própria de frases e não reconhecia "You exceeded your current quota"
 * (`insufficient_quota`), que a fila de espera por saldo
 * (lib/agent-engine/queue/espera-de-saldo.ts) já tratava como falta de saldo.
 * Hoje as duas leem `FRASES_DE_SEM_SALDO`; tirar a frase de lá reprova este caso.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { avisosDeSaldoDaIa } from "@/lib/ai/saude-do-saldo";

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "5a1d0000-0000-4000-8000-000000005312";
const OUTRA_ORG = "5a1d0000-0000-4000-8000-000000005313";
const CONTATO = "5a1d0000-0000-4000-8000-000000005314";
const JOB = "5a1d0000-0000-4000-8000-000000005315";

async function erro(
  org: string,
  provider: string,
  purpose: string,
  mensagem: string,
  extra: { job?: string; origem?: string; http?: number } = {},
) {
  await pool.query(
    `insert into llm_calls (organization_id, job_id, purpose, provider, model, status, error_code,
                            error_message, http_status, origem_da_escolha, created_at)
     values ($1, $2, $3, $4, 'm', 'erro', 'limite_ou_saldo', $5, $6, $7, now() - interval '10 minutes')`,
    [org, extra.job ?? null, purpose, provider, mensagem, extra.http ?? 400, extra.origem ?? null],
  );
}

beforeAll(async () => {
  for (const [id, slug] of [
    [ORG, "aviso-saldo-a"],
    [OUTRA_ORG, "aviso-saldo-b"],
  ]) {
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $4)
       on conflict (id) do nothing`,
      [id, slug, slug, slug],
    );
  }
  await pool.query(
    `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'c', '+5511900005312')`,
    [CONTATO, ORG],
  );
  await pool.query(
    `insert into job_queue (id, organization_id, contact_id, kind) values ($1, $2, $3, 'inbound_turn')`,
    [JOB, ORG, CONTATO],
  );
  await erro(ORG, "anthropic", "agent_turn", "Your credit balance is too low to access the Anthropic API.", {
    job: JOB,
    origem: "padrao_da_organizacao",
  });
  await erro(
    ORG,
    "openai",
    "transcricao_de_audio",
    '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}',
    { http: 429 },
  );
  await erro(ORG, "google", "transcricao_de_audio", "Rate limit reached for requests", { http: 429 });
});

afterAll(async () => {
  await pool.end();
});

describe("avisosDeSaldoDaIa no baseline", () => {
  it("falta de saldo num turno de atendimento acende o aviso vermelho", async () => {
    expect(await avisosDeSaldoDaIa(pool, ORG)).toContainEqual({ provider: "anthropic", atendimento: true });
  });

  it("a falta de saldo da OpenAI que a fila já reconhece acende a faixa, como etapa auxiliar", async () => {
    expect(await avisosDeSaldoDaIa(pool, ORG)).toContainEqual({ provider: "openai", atendimento: false });
  });

  it("um 429 de limite de ritmo não é falta de saldo", async () => {
    const avisos = await avisosDeSaldoDaIa(pool, ORG);
    expect(avisos.map((a) => a.provider)).not.toContain("google");
  });

  it("outra organização não vê os avisos desta", async () => {
    expect(await avisosDeSaldoDaIa(pool, OUTRA_ORG)).toEqual([]);
  });

  it("um sucesso depois do erro, no mesmo ponto, apaga o aviso", async () => {
    await pool.query(
      `insert into llm_calls (organization_id, job_id, purpose, provider, model, status, origem_da_escolha, created_at)
       values ($1, $2, 'agent_turn', 'anthropic', 'm', 'ok', 'padrao_da_organizacao', now() - interval '1 minute')`,
      [ORG, JOB],
    );
    const avisos = await avisosDeSaldoDaIa(pool, ORG);
    expect(avisos.map((a) => a.provider)).not.toContain("anthropic");
  });

  it("falha antiga de sentiment_classify sem origem deixa de avisar quando a organização troca de provedor", async () => {
    const orgTroca = "5a1d0000-0000-4000-8000-000000005316";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1, 'aviso-saldo-troca', 'aviso-saldo-troca', 'aviso-saldo-troca', '{"llm":{"provider":"openai","default_model":"gpt-6-luna"}}'::jsonb)
       on conflict (id) do nothing`,
      [orgTroca],
    );
    await erro(orgTroca, "deepseek", "sentiment_classify", '{"message":"Insufficient Balance"}');
    const avisos = await avisosDeSaldoDaIa(pool, orgTroca);
    expect(avisos.map((a) => a.provider)).not.toContain("deepseek");
  });

  // O saldo da chave da instalação é um só: a faixa ficava presa em pontos raros
  // (visão de imagem, juiz do volante) que só se apagavam rodando de novo com sucesso,
  // mesmo com o atendimento e o roteador já respondendo pela mesma chave.
  it("um sucesso em outro ponto pela mesma chave da instalação apaga o aviso dos pontos raros", async () => {
    const orgChave = "5a1d0000-0000-4000-8000-000000005319";
    const contatoChave = "5a1d0000-0000-4000-8000-00000000531a";
    const jobErro = "5a1d0000-0000-4000-8000-00000000531b";
    const jobOk = "5a1d0000-0000-4000-8000-00000000531c";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1, 'aviso-saldo-chave', 'aviso-saldo-chave', 'aviso-saldo-chave', '{"llm":{"provider":"openai"}}'::jsonb)
       on conflict (id) do nothing`,
      [orgChave],
    );
    // O insert não basta: a org nasce com o provedor padrão (anthropic) e o aviso de "padrão da
    // organização" só vale para o provedor da org. Fixa a OpenAI depois de criada.
    await pool.query(
      `update organizations set settings = jsonb_set(settings, '{llm,provider}', '"openai"') where id = $1`,
      [orgChave],
    );
    await pool.query(
      `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'c', '+5511900005319')`,
      [contatoChave, orgChave],
    );
    for (const job of [jobErro, jobOk]) {
      await pool.query(
        `insert into job_queue (id, organization_id, contact_id, kind) values ($1, $2, $3, 'inbound_turn')`,
        [job, orgChave, contatoChave],
      );
    }
    const quota = '{"error":{"message":"You exceeded your current quota","code":"insufficient_quota"}}';
    await erro(orgChave, "openai", "transcricao_de_audio", quota, { http: 429 });
    await erro(orgChave, "openai", "flywheel_judge", quota, { http: 429, job: jobErro, origem: "padrao_da_organizacao" });
    expect(await avisosDeSaldoDaIa(pool, orgChave)).toContainEqual({ provider: "openai", atendimento: false });

    await pool.query(
      `insert into llm_calls (organization_id, job_id, purpose, provider, model, status, origem_da_escolha, created_at)
       values ($1, $2, 'intent_router', 'openai', 'm', 'ok', 'padrao_da_organizacao', now() - interval '1 minute')`,
      [orgChave, jobOk],
    );
    expect(await avisosDeSaldoDaIa(pool, orgChave)).toEqual([]);
  });

  it("um sucesso de outro provedor não apaga o aviso da OpenAI", async () => {
    const orgOutro = "5a1d0000-0000-4000-8000-00000000531d";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1, 'aviso-saldo-outro', 'aviso-saldo-outro', 'aviso-saldo-outro', '{"llm":{"provider":"openai"}}'::jsonb)
       on conflict (id) do nothing`,
      [orgOutro],
    );
    await erro(orgOutro, "openai", "transcricao_de_audio", "insufficient_quota", { http: 429 });
    await pool.query(
      `insert into llm_calls (organization_id, purpose, provider, model, status, created_at)
       values ($1, 'transcricao_de_audio', 'google', 'm', 'ok', now() - interval '1 minute')`,
      [orgOutro],
    );
    expect(await avisosDeSaldoDaIa(pool, orgOutro)).toContainEqual({ provider: "openai", atendimento: false });
  });

  // Controles da regra acima: ela só junta por provedor quando a chave da instalação é a
  // única chave possível. O serviço de transcrição da instalação sai por TRANSCRIPTION_API_KEY
  // (outra chave, às vezes outro fornecedor) e grava provider 'openai' como protocolo (#4697).
  it("o sucesso pela chave da instalação não apaga a falha de saldo do serviço de transcrição", async () => {
    const orgServico = "5a1d0000-0000-4000-8000-00000000531e";
    const contatoServico = "5a1d0000-0000-4000-8000-00000000531f";
    const jobOk = "5a1d0000-0000-4000-8000-000000005320";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name) values ($1, 'aviso-saldo-servico', 'aviso-saldo-servico', 'aviso-saldo-servico')
       on conflict (id) do nothing`,
      [orgServico],
    );
    await pool.query(
      `update organizations set settings = jsonb_set(settings, '{llm,provider}', '"openai"') where id = $1`,
      [orgServico],
    );
    await pool.query(
      `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'c', '+5511900005320')`,
      [contatoServico, orgServico],
    );
    await pool.query(
      `insert into job_queue (id, organization_id, contact_id, kind) values ($1, $2, $3, 'inbound_turn')`,
      [jobOk, orgServico, contatoServico],
    );
    await erro(orgServico, "openai", "transcricao_de_audio", "insufficient_quota", {
      http: 429,
      origem: "servico_da_instalacao",
    });
    await pool.query(
      `insert into llm_calls (organization_id, job_id, purpose, provider, model, status, origem_da_escolha, created_at)
       values ($1, $2, 'agent_turn', 'openai', 'm', 'ok', 'padrao_da_organizacao', now() - interval '1 minute')`,
      [orgServico, jobOk],
    );
    expect(await avisosDeSaldoDaIa(pool, orgServico)).toContainEqual({ provider: "openai", atendimento: false });
  });

  // Com 2+ credenciais do provedor, `c` fica nulo sem dizer qual chave saiu: a visão usa a
  // credencial do vínculo (workers/media-derive-worker.ts) e grava sem origem, e o padrão da
  // organização sai pela credencial mais recente. O sucesso de uma não prova o saldo da outra.
  it("com duas credenciais do provedor, o sucesso pelo padrão da organização não apaga a falha da visão", async () => {
    const orgDuas = "5a1d0000-0000-4000-8000-000000005321";
    const contatoDuas = "5a1d0000-0000-4000-8000-000000005322";
    const jobOk = "5a1d0000-0000-4000-8000-000000005323";
    const credVinculo = "5a1d0000-0000-4000-8000-000000005324";
    const credRecente = "5a1d0000-0000-4000-8000-000000005325";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name) values ($1, 'aviso-saldo-duas', 'aviso-saldo-duas', 'aviso-saldo-duas')
       on conflict (id) do nothing`,
      [orgDuas],
    );
    await pool.query(
      `update organizations set settings = jsonb_set(settings, '{llm,provider}', '"openai"') where id = $1`,
      [orgDuas],
    );
    for (const [id, label, criada] of [
      [credVinculo, "vinculo", "2 days"],
      [credRecente, "recente", "1 day"],
    ]) {
      await pool.query(
        `insert into ai_provider_credentials (id, organization_id, provider, label, api_key_encrypted, api_key_iv,
                                              api_key_tag, api_key_last4, validated_at, created_at)
         values ($1, $2, 'openai', $3, '\\x00', '\\x00', '\\x00', '0000', now() - $4::interval, now() - $4::interval)`,
        [id, orgDuas, label, criada],
      );
    }
    await pool.query(
      `insert into ai_purpose_bindings (organization_id, purpose, provider, model_id, credential_id, is_enabled, updated_at)
       values ($1, 'visao_de_imagem', 'openai', 'm', $2, true, now() - interval '1 day')`,
      [orgDuas, credVinculo],
    );
    await pool.query(
      `insert into contacts (id, organization_id, name, phone_number) values ($1, $2, 'c', '+5511900005323')`,
      [contatoDuas, orgDuas],
    );
    await pool.query(
      `insert into job_queue (id, organization_id, contact_id, kind) values ($1, $2, $3, 'inbound_turn')`,
      [jobOk, orgDuas, contatoDuas],
    );
    await erro(orgDuas, "openai", "visao_de_imagem", "insufficient_quota", { http: 429 });
    await pool.query(
      `insert into llm_calls (organization_id, job_id, purpose, provider, model, status, origem_da_escolha, created_at)
       values ($1, $2, 'agent_turn', 'openai', 'm', 'ok', 'padrao_da_organizacao', now() - interval '1 minute')`,
      [orgDuas, jobOk],
    );
    expect(await avisosDeSaldoDaIa(pool, orgDuas)).toContainEqual({ provider: "openai", atendimento: false });
  });

  // Controle do escopo da regra acima: ela vale só para o clima. A visão de imagem
  // ainda grava sem origem, e quando a credencial do vínculo não resolve o worker
  // recua para o provedor da organização com o vínculo ligado
  // (workers/media-derive-worker.ts). Essa falha é ATUAL e tem de avisar.
  it("falha de saldo da visão de imagem sem origem, no recuo para o provedor da organização, continua avisando", async () => {
    const orgVisao = "5a1d0000-0000-4000-8000-000000005317";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1, 'aviso-saldo-visao', 'aviso-saldo-visao', 'aviso-saldo-visao', '{"llm":{"provider":"openai","default_model":"gpt-6-luna"}}'::jsonb)
       on conflict (id) do nothing`,
      [orgVisao],
    );
    await pool.query(
      `insert into ai_purpose_bindings (organization_id, purpose, provider, model_id, is_enabled, updated_at)
       values ($1, 'visao_de_imagem', 'openrouter', 'qwen/qwen3.8-vl', true, now() - interval '1 day')`,
      [orgVisao],
    );
    await erro(orgVisao, "openai", "visao_de_imagem", '{"message":"Insufficient Balance"}');
    const avisos = await avisosDeSaldoDaIa(pool, orgVisao);
    expect(avisos).toContainEqual({ provider: "openai", atendimento: false });
  });

  // A origem `padrao` do gateway é "a chave da instalação atendeu": com o vínculo
  // do clima ligado e a credencial dele sem decifrar, o clima recua para a chave
  // Anthropic do `.env`. Se essa chave fica sem saldo, a falha é ATUAL. Gravada como
  // `variavel_de_ambiente`, ela entrava no join do vínculo e saía pelo
  // `b.purpose is null`; como `chave_da_instalacao`, cai no `else true` e avisa.
  it("falha de saldo do clima pela chave da instalação, com o vínculo ligado para outro provedor, continua avisando", async () => {
    const orgInstalacao = "5a1d0000-0000-4000-8000-000000005318";
    await pool.query(
      `insert into organizations (id, slug, legal_name, display_name, settings)
       values ($1, 'aviso-saldo-instalacao', 'aviso-saldo-instalacao', 'aviso-saldo-instalacao', '{"llm":{"provider":"openrouter"}}'::jsonb)
       on conflict (id) do nothing`,
      [orgInstalacao],
    );
    await pool.query(
      `insert into ai_purpose_bindings (organization_id, purpose, provider, model_id, is_enabled, updated_at)
       values ($1, 'sentiment_classify', 'openrouter', 'qwen/qwen3.8', true, now() - interval '1 day')`,
      [orgInstalacao],
    );
    await erro(orgInstalacao, "anthropic", "sentiment_classify", '{"message":"Insufficient Balance"}', {
      origem: "chave_da_instalacao",
    });
    const avisos = await avisosDeSaldoDaIa(pool, orgInstalacao);
    expect(avisos).toContainEqual({ provider: "anthropic", atendimento: false });
  });
});
