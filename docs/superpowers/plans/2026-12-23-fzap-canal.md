# Canal FZAP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar o provedor de canal `fzap` nativo no seam do DeskcommCRM, com conexão gerenciada ou manual, QR/status, envio e recebimento de mensagens 1:1, saúde, tela neutra em Conexões, documentação de contrato e guias internos atualizados.

**Architecture:** O transporte FZAP mora em `lib/channels/fzap/` e no adapter `lib/channels/adapters/fzap.ts`; tudo fora de `lib/channels/` fala pelo barrel neutro `lib/channels/whatsapp-qr/` e por rotas neutras `app/api/v1/channels/whatsapp-qr/*`. O webhook entra pela rota genérica existente `/api/v1/webhooks/channel/[token]`, ganha ramo de autenticação/ingestão no seam, e o arquivo do corpo é redigido antes de ir para `webhook_events_log`. A API nativa do FZAP (`/session/*`, `/chat/*`, `/webhook`, headers `token`/`Authorization`) é a única usada; `/waha` fica proibido.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 6 estrito, Tailwind 4/shadcn, Supabase Postgres + RLS, Zod 4, Vitest 4, Playwright (prova visual), FZAP API nativa (whatsmeow/QR).

**Spec:** `docs/superpowers/specs/2026-12-23-fzap-canal-design.md`

## Global Constraints

- Provider id exatamente `fzap`, selecionável ao lado de `waha`, `meta_cloud`, `zernio`, `datafy`, `telegram`, `twilio`, `webchat`; WAHA continua existindo.
- Nome de provedor (`fzap`/`Fzap`) só pode aparecer em `lib/channels/` e `lib/channels/adapters/fzap.ts`. Rota, tela, componente, rota genérica, worker e feature não nomeiam o provider. `scripts/lint-channels.pattern.ts` ganha `fzap`/`Fzap` no mesmo commit do provider.
- **Nunca** chamar `/waha` (camada de compatibilidade não primária; mídia exige `WAHA_MEGA`).
- **Nunca** chamar `/session/logout`, `/session/reset` ou `DELETE /admin/users` ao desconectar pelo CRM. Desconectar remove somente o webhook que nós criamos (`fzap_webhook_id`), se houver.
- `connected: true` é websocket ativo; só `loggedIn: true` é `WORKING`. `connected` sem `loggedIn` nunca vira número autenticado.
- Credenciais: URL base + token da instância são por sessão, cifrados com `encryptWebhookSecret`/`decryptWebhookSecret`; `FZAP_BASE_URL`/`FZAP_ADMIN_TOKEN` são opcionais e só habilitam o modo gerenciado. Operação de instância **nunca** cai para o token de admin.
- Segredos nunca voltam em resposta de API, log, `metadata`, `webhook_events_log.raw_body` ou `payload_parsed`; token da instância e `x-fzap-secret` são redigidos antes do arquivamento.
- Webhook FZAP é fail-closed: path token válido + sessão não arquivada + segredo conferido em tempo constante. Fallback por campo `token` do corpo só é ativado depois de medição ao vivo provar que o FZAP não entrega cabeçalhos customizados.
- Toda rota mutante usa `requireRole("admin")`, `requireSupportWrite()` antes do efeito, `organization_id` da sessão (nunca do corpo), Zod, `ok()`/`fail()`, `audit()`; consultas com service role filtram `organization_id` manualmente.
- Migração em tripla: `supabase/migrations/20261223120000_9793_canal_fzap.sql` com linha `-- manifest:`, apêndice idempotente **idêntico byte a byte** no fim de `supabase/baseline.sql`, sem editar migração aplicada e sem linha nova em `MANIFEST.md`. Nunca reescrever CHECK fora dos blocos finais autoritativos do baseline.
- Env nova obrigatoriamente em `lib/env.ts` **e** `.env.example`; opcional, nunca derruba o boot.
- Fragmento `.changes/` com `impacto: capacidade_nova`, seção de adicionado, efeito do operador: quem não usa FZAP não muda nada.
- Documentação e guias: criar `docs/integracao/fzap-canal.md`; atualizar `.agents/skills/deskcomm-instalar/SKILL.md`, `.agents/skills/deskcomm-operacao/SKILL.md` e `.agents/skills/deskcomm-cliente-novo/SKILL.md`; rodar `pnpm skills:sync`. **Não** inserir nome de provedor nas skills genéricas do superpowers.
- Nada de inventar contrato FZAP: itens não confirmados ficam marcados como `PENDENTE DE MEDIÇÃO` com sonda real e fixture; a entrega não é declarada pronta sem a Task 12.
- Verificação mínima: `pnpm gov:verify`, `pnpm test:db`, `pnpm test:shell` só se packaging for tocado, prova visual com instância FZAP real. Comandos de arquivo único: `pnpm vitest run <arquivo>`.

---

## Estrutura de arquivos

| Caminho | Responsabilidade |
|---|---|
| `supabase/migrations/20261223120000_9793_canal_fzap.sql` | Colunas FZAP, CHECKs, índice único parcial, trigger de servidor |
| `supabase/baseline.sql` | Blocos finais de CHECK atualizados + apêndice idêntico da 9793 |
| `tests/invariants/canal-fzap-credencial-e-vinculo.test.ts` | Prova de banco: CHECK, índice, trigger, RLS, `webhook_events_log` |
| `lib/env.ts`, `.env.example` | `FZAP_BASE_URL`, `FZAP_ADMIN_TOKEN` opcionais |
| `lib/channels/types.ts` | `ChannelProvider` ganha `"fzap"` |
| `lib/channels/capabilities.ts` | Constante, capabilities, listas de mensagem/telefone/sem campanha |
| `lib/channels/session-ref.ts` | Ramo FZAP em `ChannelSessionRef`, `resolveSessionRef`, colunas do select |
| `lib/channels/presentation.ts`, `lib/channels/templates-fonte.ts` | Marca `whatsapp`; fonte de templates `null` |
| `lib/channels/index.ts` | Registro `ADAPTERS.fzap` |
| `lib/channels/adapters/fzap.ts` | Tradução do envelope neutro para a API nativa; envio, reação, leitura, saúde, mídia |
| `lib/channels/fzap/http.ts` | URL segura/anti-SSRF, requisição HTTP, mapeamento de erro/rate limit |
| `lib/channels/fzap/credentials.ts` | Resolução fail-closed de credenciais por sessão; helpers do modo gerenciado |
| `lib/channels/fzap/webhook.ts` | Parser puro dos dois envelopes documentados, eventos, assinatura e redação |
| `lib/channels/fzap/inbound.ts` | Efeitos: contato, conversa, mensagem, mídia, ack, reação, status |
| `lib/channels/fzap/connect.ts` | Provisionamento gerenciado, conexão manual, QR, status, webhook CRUD, desconexão |
| `lib/channels/whatsapp-qr/index.ts` | Barrel neutro para rotas e tela |
| `lib/channels/inbound.ts` | Ramo FZAP em `acceptsInboundWebhook`, `verifyInboundWebhookSignature`, `handleInboundWebhook` |
| `lib/channels/arquivo-de-webhook.ts` | Redação antes de arquivar (`fzap`), header `x-fzap-secret` proibido no arquivo |
| `app/api/v1/channels/whatsapp-qr/route.ts` | `GET` estado/listagem/modos; `POST` ações com RBAC/auditoria |
| `app/api/v1/channels/whatsapp-qr/status/route.ts` | `GET` status vivo normalizado + QR efêmero |
| `app/api/v1/channel-sessions/[id]/route.ts` | Limpeza do webhook FZAP na exclusão/arquivamento da conexão |
| `components/connections/CanalWhatsappQrClient.tsx` | Tela neutra: modo gerenciado, formulário manual, QR, reconectar/desconectar |
| `components/connections/ConexoesShell.tsx`, `app/app/connections/page.tsx` | Aba opcional com rótulo vindo do servidor |
| `lib/i18n/dicionario.ts`, `lib/i18n/traducoes/en.json`, `lib/i18n/traducoes/pt-PT.json` | Chaves de copy nos idiomas servidos (PT-BR/es no dicionário, EN/PT-PT nos catálogos) |
| `docs/integracao/fzap-canal.md` | Matriz endpoint → confirmado → conflito → medido ao vivo |
| `.agents/skills/deskcomm-{instalar,operacao,cliente-novo}/SKILL.md` + `.claude/skills/` | Guias embutidos e espelho via `pnpm skills:sync` |
| `.changes/canal-fzap.md` | Fragmento de release |
| `scripts/lint-channels.pattern.ts` | Catraca de grafia `fzap`/`Fzap` |

---

### Task 1: Schema, migração em tripla e invariantes de banco

**Files:**
- Create: `supabase/migrations/20261223120000_9793_canal_fzap.sql`
- Modify: `supabase/baseline.sql` (blocos finais de CHECK em `channel_sessions_provider_check`, `channel_sessions_provider_ref_check`, `webhook_events_log_provider_check`; apêndice no fim)
- Create: `tests/invariants/canal-fzap-credencial-e-vinculo.test.ts`
- Modify: `tests/unit/baseline-e-cadeia-chegam-ao-mesmo-schema.test.ts` somente se a lista de migrations versionadas for explícita (verificar; se derivada, não tocar)

**Interfaces:**
- Consumes: helpers `sql`, `lastLine`, `GOV_ORG`, `GOV_ADMIN`, `seedGov` de `tests/invariants/gov-helpers.ts`.
- Produces: colunas `channel_sessions.fzap_instance_id text`, `fzap_token_encrypted bytea`, `fzap_base_url text`, `fzap_webhook_id text`; `provider = 'fzap'` aceito em `channel_sessions` e `webhook_events_log`; índice `channel_sessions_fzap_instance_id_ativo_unique`; trigger `fn_channel_sessions_ligacao_ao_provedor_e_do_servidor` cobrindo as quatro colunas.

- [ ] **Step 1: Escrever a migração**

Crie `supabase/migrations/20261223120000_9793_canal_fzap.sql` com exatamente este conteúdo (o `-- manifest:` é obrigatório e o bloco é idempotente):

```sql
-- manifest: canal FZAP — colunas fzap_instance_id, fzap_token_encrypted, fzap_base_url e fzap_webhook_id em channel_sessions; provider 'fzap' nos CHECKs de channel_sessions e webhook_events_log; ramo fzap em channel_sessions_provider_ref_check exigindo token cifrado e base URL; índice único parcial por (organization_id, fzap_instance_id) ativo; trigger de ligação ao provedor passa a proteger as colunas FZAP de escrita por authenticated/anon.
--
-- 9793 · Canal FZAP. Provider de WhatsApp por QR/Whatsmeow operado por API nativa.
-- A credencial da instância (token) e o segredo do webhook são cifrados;
-- `fzap_instance_id` pode ser nulo no modo manual quando a instância não informa id,
-- e por isso o ramo do CHECK não o exige. A URL base é exigida em todo modo porque
-- sem ela não há como falar com a instância. `conversations.channel` não muda:
-- FZAP transporta WhatsApp, e a conversa continua 'whatsapp'.
--
-- Alargamento puro dos CHECKs: nenhuma linha existente é violada. O índice único
-- parcial só considera linhas ativas `provider = 'fzap'` com `fzap_instance_id`
-- não nulo; não há dado antigo a deduplicar.

alter table public.channel_sessions
  add column if not exists fzap_instance_id text,
  add column if not exists fzap_token_encrypted bytea,
  add column if not exists fzap_base_url text,
  add column if not exists fzap_webhook_id text;

comment on column public.channel_sessions.fzap_instance_id is
  'Id da instância no FZAP (data.id de POST /admin/users). Nulo no modo manual quando a instância não informa id.';
comment on column public.channel_sessions.fzap_token_encrypted is
  'Token da instância FZAP cifrado. Segredo do servidor; authenticated/anon não lê nem escreve.';
comment on column public.channel_sessions.fzap_base_url is
  'Base URL do FZAP resolvida na conexão (env gerenciado ou informada no modo manual), sem barra final.';
comment on column public.channel_sessions.fzap_webhook_id is
  'Id do webhook criado por nós no FZAP (data.id de POST /webhook). Usado para atualizar/remover somente o nosso webhook.';

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_check
    check (provider in ('waha', 'meta_cloud', 'zernio', 'zernio_social', 'wacalls', 'datafy', 'telegram', 'twilio', 'webchat', 'fzap'));

alter table public.channel_sessions
  drop constraint if exists channel_sessions_provider_ref_check;

alter table public.channel_sessions
  add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha' and waha_session_name is not null) or
    (provider = 'meta_cloud' and meta_phone_number_id is not null) or
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls' and wacalls_session_id is not null) or
    (provider = 'datafy' and datafy_phone_number_id is not null) or
    (provider = 'telegram' and telegram_bot_id is not null) or
    (provider = 'twilio' and twilio_phone_number_sid is not null) or
    (provider = 'webchat' and webchat_public_key is not null) or
    (provider = 'fzap' and fzap_token_encrypted is not null and fzap_base_url is not null)
  );

alter table public.webhook_events_log
  drop constraint if exists webhook_events_log_provider_check;

alter table public.webhook_events_log
  add constraint webhook_events_log_provider_check check (provider in (
    'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy', 'telegram', 'twilio',
    'stripe', 'asaas', 'efi', 'loja_integrada', 'yampi', 'fzap'
  ));

create unique index if not exists channel_sessions_fzap_instance_id_ativo_unique
  on public.channel_sessions (organization_id, fzap_instance_id)
  where provider = 'fzap' and archived_at is null and fzap_instance_id is not null;

comment on index public.channel_sessions_fzap_instance_id_ativo_unique is
  'O mesmo fzap_instance_id ativo não pode aparecer duas vezes na mesma organização (canal FZAP).';

create or replace function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.zernio_credencial_da_instalacao then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.zernio_credencial_da_instalacao
       or new.zernio_account_id is not null
       or new.zernio_profile_id is not null
       or new.zernio_webhook_id is not null
       or new.meta_token_encrypted is not null
       or new.meta_phone_number_id is not null
       or new.meta_waba_id is not null
       or new.meta_connection_origin is not null
       or new.fzap_instance_id is not null
       or new.fzap_token_encrypted is not null
       or new.fzap_base_url is not null
       or new.fzap_webhook_id is not null then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.zernio_credencial_da_instalacao, new.zernio_account_id, new.zernio_profile_id, new.zernio_webhook_id)
       is distinct from
     (old.zernio_credencial_da_instalacao, old.zernio_account_id, old.zernio_profile_id, old.zernio_webhook_id)
     or (new.meta_token_encrypted, new.meta_phone_number_id, new.meta_waba_id, new.meta_connection_origin)
       is distinct from
     (old.meta_token_encrypted, old.meta_phone_number_id, old.meta_waba_id, old.meta_connection_origin)
     or (new.fzap_instance_id, new.fzap_token_encrypted, new.fzap_base_url, new.fzap_webhook_id)
       is distinct from
     (old.fzap_instance_id, old.fzap_token_encrypted, old.fzap_base_url, old.fzap_webhook_id)
     or (old.zernio_credencial_da_instalacao and
         (new.archived_at, new.provider, new.organization_id, new.phone_number)
           is distinct from
         (old.archived_at, old.provider, old.organization_id, old.phone_number)) then
    raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
  end if;
  return new;
end;
$fn$;

revoke execute on function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor() from public, anon, authenticated;

notify pgrst, 'reload schema';
```

- [ ] **Step 2: Aplicar a tripla no baseline**

No `supabase/baseline.sql`:
1. Atualize o bloco final das constraints em `channel_sessions` (o bloco que contém `'waha'::text, 'meta_cloud'::text, ... 'webchat'::text`) acrescentando `'fzap'::text` na lista de `channel_sessions_provider_check` e o ramo `(provider = 'fzap' and fzap_token_encrypted is not null and fzap_base_url is not null)` em `channel_sessions_provider_ref_check`.
2. Atualize o bloco único de `webhook_events_log_provider_check` (lista com `'yampi'`) acrescentando `'fzap'`.
3. Cole o conteúdo integral do arquivo da migration **sem alterar uma linha** imediatamente antes do bloco final `-- O arquivo de recebimentos guarda endereço...` (perto do fim do arquivo, antes dos blocos finais de grants/travas). Não acrescente linha em `supabase/migrations/MANIFEST.md`.

- [ ] **Step 3: Escrever o teste de invariantes**

Crie `tests/invariants/canal-fzap-credencial-e-vinculo.test.ts`:

```ts
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, lastLine, seedGov, sql } from "./gov-helpers";
import { motivoDoErro } from "./psql-transporte";

const FZAP = "f9793000-0000-4000-8000-000000000001";
const ORG_B = "f9793000-0000-4000-8000-0000000000b1";
const RECUSA = "canal_ligacao_ao_provedor_e_do_servidor";

const linhaValida = `
  insert into public.channel_sessions
    (id, organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url,
     fzap_webhook_id, webhook_secret_encrypted, webhook_path_token, phone_number, display_name)
  values ('${FZAP}', '${GOV_ORG}', 'fzap', 'inst-1', '\\x01'::bytea, 'https://fzap.example.com',
          'wh-1', '\\x00'::bytea, 'tok-fzap-9793', '+5511999990001', 'FZAP teste');`;

function erroDe(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    return motivoDoErro(err);
  }
}

function tentarInsert(provider: string, extra = ""): string {
  return lastLine(
    sql(`
      create function pg_temp.tentar() returns text language plpgsql as $f$
      declare restricao text;
      begin
        insert into public.channel_sessions (organization_id, provider ${extra ? ", " + extra.split("=")[0] : ""})
        values ('${GOV_ORG}', '${provider}' ${extra ? ", " + extra.split("=")[1] : ""});
        return 'aceito';
      exception when unique_violation then
        get stacked diagnostics restricao = constraint_name;
        return restricao;
      exception when check_violation then
        return 'check_violation';
      end $f$;
      select pg_temp.tentar();
    `),
  );
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_B}', 'fzap-9793-b', 'FZAP 9793 B', 'FZAP 9793 B') on conflict do nothing;
  `);
});

describe("9793: credenciais FZAP são do servidor e o vínculo ativo é único", () => {
  it("⭐ o service role grava a sessão FZAP válida; o admin da organização não consegue ler o token cifrado nem gravar as colunas FZAP", () => {
    sql(`
      begin;
      ${linhaValida};
      rollback;`);

    const erroInsert = erroDe(() =>
      sql(`
        begin;
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        insert into public.channel_sessions
          (organization_id, provider, fzap_token_encrypted, fzap_base_url)
        values ('${GOV_ORG}', 'fzap', '\\x01'::bytea, 'https://fzap.example.com');
        rollback;`),
    );
    expect(erroInsert).toContain(RECUSA);

    const erroUpdate = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        update public.channel_sessions set fzap_token_encrypted = '\\x02'::bytea where id = '${FZAP}';
        rollback;`),
    );
    expect(erroUpdate).toContain(RECUSA);

    const erroLeitura = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        set local role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}","role":"authenticated"}', true) is not null;
        select count(*) from public.channel_sessions where id = '${FZAP}' and fzap_token_encrypted is not null;
        rollback;`),
    );
    expect(erroLeitura).toMatch(/permission denied|42501/);
  });

  it("⭐ sessão fzap sem token cifrado ou sem base URL é recusada pelo CHECK", () => {
    expect(tentarInsert("fzap", "fzap_base_url='https://fzap.example.com'")).toBe("check_violation");
    expect(tentarInsert("fzap", "fzap_token_encrypted='\\x01'::bytea")).toBe("check_violation");
  });

  it("⭐ índice único parcial: duplicata ativa levanta unique_violation com o nome do índice; arquivada não ocupa", () => {
    const duplicata = erroDe(() =>
      sql(`
        begin;
        ${linhaValida};
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number)
        values ('${GOV_ORG}', 'fzap', 'inst-1', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-2', '+5511999990002');
        rollback;`),
    );
    expect(duplicata).toContain("channel_sessions_fzap_instance_id_ativo_unique");

    expect(() =>
      sql(`
        begin;
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number, archived_at)
        values ('${GOV_ORG}', 'fzap', 'inst-arq', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-3', '+5511999990003', now());
        insert into public.channel_sessions
          (organization_id, provider, fzap_instance_id, fzap_token_encrypted, fzap_base_url, webhook_secret_encrypted, webhook_path_token, phone_number)
        values ('${GOV_ORG}', 'fzap', 'inst-arq', '\\x01'::bytea, 'https://fzap.example.com', '\\x00'::bytea, 'tok-4', '+5511999990004');
        rollback;`),
    ).not.toThrow();
  });

  it("webhook_events_log aceita provider fzap (a rota genérica arquiva com o provider da sessão)", () => {
    const r = lastLine(
      sql(`
        begin;
        insert into public.webhook_events_log (organization_id, channel_session_id, provider, http_method, raw_body, status)
        values ('${GOV_ORG}', '${FZAP}', 'fzap', 'POST', '{}', 'received') returning provider;
        rollback;`),
    );
    expect(r).toBe("fzap");
  });
});
```

> Ajuste o primeiro `it` de índice: ele deve ficar apenas com o controle de duplicata descrito no `it` seguinte; remova o `sql(...)` que não captura exceção do primeiro caso. O caso com `erroDe` é o que mede `unique_violation`.

- [ ] **Step 4: Rodar o teste de banco para ver o estado inicial/implementação**

Run: `pnpm test:db tests/invariants/canal-fzap-credencial-e-vinculo.test.ts`
Expected: com a tripla aplicada, PASS; sem o apêndice no baseline, FAIL mostrando schema divergente.

- [ ] **Step 5: Rodar os gates de baseline**

Run: `pnpm vitest run tests/unit/apendice-do-baseline-espelha-a-migration.test.ts tests/unit/check-do-baseline-nao-diverge-da-cadeia.test.ts tests/unit/baseline-reaplicavel.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261223120000_9793_canal_fzap.sql supabase/baseline.sql tests/invariants/canal-fzap-credencial-e-vinculo.test.ts
git commit -m "feat(canais): schema e invariantes do canal FZAP"
```

---

### Task 2: Variáveis de ambiente opcionais

**Files:**
- Modify: `lib/env.ts`
- Modify: `.env.example`
- Test: `tests/unit/env-example-sync.test.ts` (gate existente) e `tests/unit/canal-fzap-env.test.ts` (novo)

**Interfaces:**
- Produces: `env.FZAP_BASE_URL` e `env.FZAP_ADMIN_TOKEN` como `string` vazia por padrão.

- [ ] **Step 1: Escrever o teste falho**

Crie `tests/unit/canal-fzap-env.test.ts`:

```ts
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { env } from "@/lib/env";

describe("env FZAP opcional", () => {
  it("declara as duas variáveis no schema e no exemplo, vazias por padrão", () => {
    const envTs = readFileSync("lib/env.ts", "utf8");
    const example = readFileSync(".env.example", "utf8");
    expect(envTs).toMatch(/^\s{2}FZAP_BASE_URL: z\.string\(\)\.optional\(\)\.default\(""\),$/m);
    expect(envTs).toMatch(/^\s{2}FZAP_ADMIN_TOKEN: z\.string\(\)\.optional\(\)\.default\(""\),$/m);
    expect(example).toMatch(/^FZAP_BASE_URL=$/m);
    expect(example).toMatch(/^FZAP_ADMIN_TOKEN=$/m);
    expect(typeof env.FZAP_BASE_URL).toBe("string");
    expect(typeof env.FZAP_ADMIN_TOKEN).toBe("string");
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-env.test.ts`
Expected: FAIL — chaves ausentes.

- [ ] **Step 3: Implementar**

Em `lib/env.ts`, junto às variáveis opcionais de canal (perto de `DATAFY_ENABLED`/`WACALLS_*`), acrescente:

```ts
  // Canal FZAP (opcional). Só as duas juntas habilitam o modo gerenciado
  // (provisionar instância via POST /admin/users). Vazias não quebram o boot,
  // não escondem a aba e não afetam nenhum outro canal; o modo manual sempre existe.
  FZAP_BASE_URL: z.string().optional().default(""),
  FZAP_ADMIN_TOKEN: z.string().optional().default(""),
```

Em `.env.example`, perto do bloco de canais opcionais:

```dotenv
# Canal FZAP (opcional). Só as duas juntas habilitam "criar instância" em Conexões;
# vazias não afetam a instalação nem outros canais. O modo manual informa URL e token
# da instância pela tela. Nunca coloque o token de admin como credencial de operação.
FZAP_BASE_URL=
FZAP_ADMIN_TOKEN=
```

- [ ] **Step 4: Rodar os testes**

Run: `pnpm vitest run tests/unit/canal-fzap-env.test.ts tests/unit/env-example-sync.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/env.ts .env.example tests/unit/canal-fzap-env.test.ts
git commit -m "feat(canais): env opcional do FZAP"
```

---

### Task 3: Registro exaustivo no seam e catraca de nome

**Files:**
- Modify: `lib/channels/types.ts`
- Modify: `lib/channels/capabilities.ts`
- Modify: `lib/channels/session-ref.ts`
- Modify: `lib/channels/presentation.ts`
- Modify: `lib/channels/templates-fonte.ts`
- Modify: `lib/channels/index.ts`
- Create: `lib/channels/whatsapp-qr/index.ts` (barrel neutro mínimo; expandido na Task 8)
- Modify: `scripts/lint-channels.pattern.ts`
- Test: `tests/unit/canal-fzap-vocabulario.test.ts` (novo), `tests/unit/channel-capability-matrix.test.ts` (lista de providers), `tests/unit/lint-channels-fronteira.test.ts` se existir (verificar; padrão já tem teste)

**Interfaces:**
- Produces:
  - `ChannelProvider` inclui `"fzap"`;
  - `CHANNEL_PROVIDER_FZAP: ChannelProvider = "fzap"`;
  - `capabilitiesOf("fzap")` com `freeformOutsideWindow: true`, `requiresTemplates: false`, `canManageTemplates: false`, `banRisk: true`, `minIntervalMs: null`, `voiceNote: "opus-only"`, `groups: "none"`, `costPerMessage: false`, `alteraMensagemEnviada: false`, `podeReagir: true`, `transmissao: false`, `phonebook: false`, `whatsappLabels: false`, `statusUpdates: false`, `reportaConversao: false`, `marcaLidasPorMensagem: true`, `confirmaAckPorMensagem: false` (muda para `true` só após amostra viva de `Receipt`), `figurinha: false`, `notaDeVideo: false`;
  - `CHANNEL_SESSION_REF_COLUMNS` inclui `fzap_instance_id, fzap_base_url`;
  - `resolveSessionRef({ provider: "fzap", fzap_instance_id, fzap_base_url })` devolve `fzap_instance_id ?? fzap_base_url`;
  - `channelBrand({ provider: "fzap" }) === "whatsapp"`;
  - `fonteDeTemplates("fzap") === null`.

- [ ] **Step 1: Escrever o teste falho**

Crie `tests/unit/canal-fzap-vocabulario.test.ts`:

```ts
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { getAdapter } from "@/lib/channels";
import {
  CHANNEL_PROVIDER_FZAP,
  PROVIDERS_DE_MENSAGEM,
  PROVIDERS_DE_TELEFONE,
  capabilitiesOf,
  transportaMensagem,
} from "@/lib/channels/capabilities";
import { channelBrand } from "@/lib/channels/presentation";
import { CHANNEL_SESSION_REF_COLUMNS, resolveSessionRef } from "@/lib/channels/session-ref";
import { fonteDeTemplates } from "@/lib/channels/templates-fonte";
import { nomeiaProvider } from "../../scripts/lint-channels.pattern";

describe("canal fzap — vocabulário e seam", () => {
  it("declara o perfil auto-restrição e as capacidades aprovadas", () => {
    const caps = capabilitiesOf(CHANNEL_PROVIDER_FZAP);
    expect(caps).toMatchObject({
      freeformOutsideWindow: true,
      requiresTemplates: false,
      canManageTemplates: false,
      banRisk: true,
      minIntervalMs: null,
      voiceNote: "opus-only",
      groups: "none",
      costPerMessage: false,
      alteraMensagemEnviada: false,
      podeReagir: true,
      transmissao: false,
      phonebook: false,
      whatsappLabels: false,
      statusUpdates: false,
      reportaConversao: false,
      marcaLidasPorMensagem: true,
      confirmaAckPorMensagem: false,
      figurinha: false,
      notaDeVideo: false,
    });
  });

  it("é canal de mensagem, de telefone, e aparece como WhatsApp", () => {
    expect(transportaMensagem("fzap")).toBe(true);
    expect((PROVIDERS_DE_MENSAGEM as readonly string[]).includes("fzap")).toBe(true);
    expect((PROVIDERS_DE_TELEFONE as readonly string[]).includes("fzap")).toBe(true);
    expect(channelBrand({ provider: "fzap" })).toBe("whatsapp");
    expect(fonteDeTemplates("fzap")).toBeNull();
  });

  it("o sessionRef usa o id da instância e cai para a base URL quando o manual não informa id", () => {
    expect(resolveSessionRef({ provider: "fzap", fzap_instance_id: "inst-1", fzap_base_url: "https://a" })).toBe("inst-1");
    expect(resolveSessionRef({ provider: "fzap", fzap_instance_id: null, fzap_base_url: "https://a" })).toBe("https://a");
    expect(CHANNEL_SESSION_REF_COLUMNS).toContain("fzap_instance_id");
    expect(CHANNEL_SESSION_REF_COLUMNS).toContain("fzap_base_url");
  });

  it("o adapter está registrado e os códigos carregam o nome do provider", () => {
    const adapter = getAdapter("fzap");
    expect(adapter.provider).toBe("fzap");
    expect(adapter.codes.notConfigured).toBe("fzap_not_configured");
    expect(adapter.codes.sendFailed).toContain("fzap");
    expect(adapter.codes.throttled).toBe("fzap_throttled");
  });

  it("a catraca reconhece fzap e Fzap, nas formas separada e PascalCase", () => {
    expect(nomeiaProvider("lib/channels/fzap/client")).toBe(true);
    expect(nomeiaProvider("FZAP_BASE_URL")).toBe(true);
    expect(nomeiaProvider("FzapClient")).toBe(true);
    const pattern = readFileSync("scripts/lint-channels.pattern.ts", "utf8");
    expect(pattern).toContain("fzap");
    expect(pattern).toContain("Fzap");
  });
});
```

Em `tests/unit/channel-capability-matrix.test.ts`, acrescente `"fzap"` à constante `PROVIDERS` (o tipo `ProviderNaoVarrido` passa a cobrar).

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-vocabulario.test.ts`
Expected: FAIL — provider/adapter/constantes ausentes.

- [ ] **Step 3: Implementar o registro exaustivo**

`lib/channels/types.ts`: acrescente `| "fzap"` ao union `ChannelProvider` com comentário curto apontando `lib/channels/fzap/` e que a conversa continua `whatsapp`.

`lib/channels/capabilities.ts`:
- adicione `fzap: { ... }` em `CHANNEL_CAPABILITIES` exatamente com o perfil da seção Interfaces (com comentários de que `confirmaAckPorMensagem` fica `false` até a amostra viva de `Receipt`, e `voiceNote: "opus-only"` porque PTT documenta OGG/Opus);
- adicione `"fzap"` em `PROVIDERS_DE_MENSAGEM`, `PROVIDERS_DE_TELEFONE` e `PROVIDERS_SEM_CAMPANHA`;
- exporte `export const CHANNEL_PROVIDER_FZAP: ChannelProvider = "fzap";`.

`lib/channels/session-ref.ts`:
```ts
  | {
      provider: "fzap";
      fzap_instance_id: string | null;
      fzap_base_url: string;
    }
```
No switch:
```ts
    // O FZAP endereça a instância pelo id; no modo manual em que a instância não
    // informa id, a URL base é o identificador estável que o resolver de
    // credenciais confere junto com o token decifrado.
    case "fzap":
      return session.fzap_instance_id ?? session.fzap_base_url;
```
Acrescente `, fzap_instance_id, fzap_base_url` em `CHANNEL_SESSION_REF_COLUMNS`.

`lib/channels/presentation.ts`: `case "fzap":` junto do grupo que devolve `"whatsapp"`.

`lib/channels/templates-fonte.ts`: `fzap: null,` no `FONTE`.

`lib/channels/index.ts`: `import { fzapAdapter } from "./adapters/fzap";` (o arquivo mínimo da Task 7 ainda não existe; nesta task crie um stub com `provider: "fzap"` e `codes` completos, e a Task 7 completa os métodos — ou faça a Task 3 depois da 7 se preferir; a ordem deste plano cria o adapter mínimo já nesta task):
```ts
// lib/channels/adapters/fzap.ts (mínimo, completado na Task 7)
import type { ChannelAdapter } from "../types";

export const fzapAdapter: ChannelAdapter = {
  provider: "fzap",
  resolveRecipient: () => null,
  isConfigured: () => true,
  async send() {
    throw new Error("fzap_not_implemented");
  },
  codes: {
    notConfigured: "fzap_not_configured",
    sendFailed: "fzap_error",
    unknownError: "fzap_unknown",
    throttled: "fzap_throttled",
  },
};
```
e registre `fzap: fzapAdapter` em `ADAPTERS`.

`scripts/lint-channels.pattern.ts`: adicione `fzap` em `SEPARADO` e `Fzap` em `PASCAL`:
```ts
const SEPARADO = /(?<![a-zA-Z0-9])(waha|meta_cloud|zernio|datafy|twilio|fzap|graph\.facebook\.com)(?![a-zA-Z0-9])/i;
const PASCAL = /(Waha|Zernio|Datafy|Twilio|Fzap)(?![a-z0-9])/;
```

Crie o barrel neutro `lib/channels/whatsapp-qr/index.ts` (será completado na Task 8):
```ts
export {};
```

- [ ] **Step 4: Rodar os testes e o lint de canal**

Run: `pnpm vitest run tests/unit/canal-fzap-vocabulario.test.ts tests/unit/channel-capability-matrix.test.ts && pnpm lint:channels`
Expected: PASS e `lint:channels` sem novos ofensores (o adapter está em `lib/channels/`, permitido; não há nome fora do seam).

- [ ] **Step 5: Commit**

```bash
git add lib/channels/types.ts lib/channels/capabilities.ts lib/channels/session-ref.ts lib/channels/presentation.ts lib/channels/templates-fonte.ts lib/channels/index.ts lib/channels/adapters/fzap.ts lib/channels/whatsapp-qr/index.ts scripts/lint-channels.pattern.ts tests/unit/canal-fzap-vocabulario.test.ts tests/unit/channel-capability-matrix.test.ts
git commit -m "feat(canais): registra fzap no seam e fecha a catraca de nome"
```

---

### Task 4: Cliente HTTP FZAP, URL segura e credenciais por sessão

**Files:**
- Create: `lib/channels/fzap/http.ts`
- Create: `lib/channels/fzap/credentials.ts`
- Test: `tests/unit/canal-fzap-http.test.ts`
- Test: `tests/unit/canal-fzap-credenciais.test.ts`

**Interfaces:**
- `normalizarBaseUrl(valor: string): string | null`
- `fzapRequest<T>(input: { baseUrl: string; auth: { kind: "instance"; token: string } | { kind: "admin"; token: string }; method: "GET" | "POST" | "PUT" | "DELETE"; path: string; body?: unknown; timeoutMs?: number; fetchImpl?: typeof fetch }): Promise<FzapResult<T>>`
  - `FzapResult<T> = { ok: true; status: number; data: T } | { ok: false; status: number; motivo: "credencial" | "desconectado" | "destino_invalido" | "desacelerar" | "contrato" | "rede" | "redirecionamento"; detalhe: string }`
- `credenciaisDaInstanciaFzap(admin, { organizationId, sessionRef }): Promise<CredenciaisFzap | null>`
  - `CredenciaisFzap = { channelSessionId: string; baseUrl: string; token: string; instanceId: string | null; webhookSecret: string | null; webhookId: string | null }`
- `modoGerenciadoFzap(): { baseUrl: string; adminToken: string } | null`

- [ ] **Step 1: Escrever os testes falhos**

`tests/unit/canal-fzap-http.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizarBaseUrl, fzapRequest } from "@/lib/channels/fzap/http";

afterEach(() => vi.unstubAllGlobals());

describe("URL e cliente HTTP FZAP", () => {
  it("normaliza http/https sem barra e recusa esquema/host inválido", () => {
    expect(normalizarBaseUrl("https://fzap.exemplo.com/")).toBe("https://fzap.exemplo.com");
    expect(normalizarBaseUrl("http://10.0.0.1:8080///")).toBeNull();
    expect(normalizarBaseUrl("ftp://fzap.exemplo.com")).toBeNull();
    expect(normalizarBaseUrl("https://user:pass@fzap.exemplo.com")).toBeNull();
    expect(normalizarBaseUrl("não é url")).toBeNull();
  });

  it("usa header token na instância e Authorization no admin, sem token em URL/log", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { connected: true } }), { status: 200 }));
    const r = await fzapRequest<{ connected: boolean }>({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "instance", token: "tok-inst" },
      method: "GET",
      path: "/session/status",
      fetchImpl: f as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: true, status: 200, data: { connected: true } });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).token).toBe("tok-inst");
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();

    await fzapRequest({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "admin", token: "tok-admin" },
      method: "POST",
      path: "/admin/users",
      body: { name: "x", token: "y" },
      fetchImpl: f as unknown as typeof fetch,
    });
    const [, init2] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect((init2.headers as Record<string, string>).Authorization).toBe("tok-admin");
    expect((init2.headers as Record<string, string>).token).toBeUndefined();
  });

  it("mapeia 401/403 → credencial, 409 desconectado, 422 destino inválido, 429 desacelerar, 5xx/rede", async () => {
    const casos: Array<[number, string, string]> = [
      [401, "credencial", "no"],
      [403, "credencial", "no"],
      [409, "desconectado", "no"],
      [422, "destino_invalido", "no"],
      [429, "desacelerar", "no"],
      [500, "rede", "no"],
      [302, "redirecionamento", "no"],
    ];
    for (const [status, motivo] of casos) {
      const f = vi.fn(async () =>
        status === 302
          ? new Response(null, { status, headers: { location: "https://outro" } })
          : new Response(JSON.stringify({ success: false, error: "erro" }), { status }),
      );
      const r = await fzapRequest({
        baseUrl: "https://fzap.exemplo.com",
        auth: { kind: "instance", token: "tok" },
        method: "POST",
        path: "/chat/send/text",
        body: {},
        fetchImpl: f as unknown as typeof fetch,
      });
      expect(r.ok, `${status}`).toBe(false);
      if (!r.ok) {
        expect(r.motivo, `${status}`).toBe(motivo);
        expect(r.detalhe).not.toContain("tok");
      }
    }
  });

  it("resposta 2xx sem envelope {success:true, data} é contrato violado, não sucesso", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ oi: true }), { status: 200 }));
    const r = await fzapRequest({
      baseUrl: "https://fzap.exemplo.com",
      auth: { kind: "instance", token: "tok" },
      method: "GET",
      path: "/session/status",
      fetchImpl: f as unknown as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo).toBe("contrato");
  });
});
```

`tests/unit/canal-fzap-credenciais.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const decrypt = vi.fn();
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: (...a: unknown[]) => decrypt(...a) }));

import { credenciaisDaInstanciaFzap, modoGerenciadoFzap } from "@/lib/channels/fzap/credentials";

function adminCom(linha: Record<string, unknown> | null) {
  const calls: Array<[string, unknown[]]> = [];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => {
      calls.push([c, [v]]);
      return q;
    },
    is: () => q,
    maybeSingle: async () => ({ data: linha, error: null }),
  };
  return { db: { from: () => q } as never, calls };
}

beforeEach(() => {
  decrypt.mockReset();
  decrypt.mockResolvedValue("tok-decifrado");
  delete process.env.FZAP_BASE_URL;
  delete process.env.FZAP_ADMIN_TOKEN;
});

describe("credenciais FZAP por sessão", () => {
  it("resolve por organization_id e sessionRef (id da instância), decifra token e nunca usa admin token", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "tok-admin";
    const { db } = adminCom({
      id: "sess-1",
      fzap_instance_id: "inst-1",
      fzap_base_url: "https://fzap.manual",
      fzap_token_encrypted: "\\x01",
      webhook_secret_encrypted: "\\x02",
      fzap_webhook_id: "wh-1",
    });
    const r = await credenciaisDaInstanciaFzap(db, { organizationId: "org-1", sessionRef: "inst-1" });
    expect(r).toMatchObject({
      channelSessionId: "sess-1",
      baseUrl: "https://fzap.manual",
      token: "tok-decifrado",
      instanceId: "inst-1",
      webhookId: "wh-1",
    });
    expect(r?.token).not.toBe("tok-admin");
  });

  it("cai para a base URL como chave quando o modo manual não informou id", async () => {
    const { db, calls } = adminCom({
      id: "sess-2",
      fzap_instance_id: null,
      fzap_base_url: "https://fzap.manual",
      fzap_token_encrypted: "\\x01",
      webhook_secret_encrypted: "\\x02",
      fzap_webhook_id: null,
    });
    const r = await credenciaisDaInstanciaFzap(db, { organizationId: "org-1", sessionRef: "https://fzap.manual" });
    expect(r?.baseUrl).toBe("https://fzap.manual");
    expect(calls.some(([c, v]) => c === "organization_id" && v[0] === "org-1")).toBe(true);
    expect(calls.some(([c, v]) => c === "fzap_base_url" && v[0] === "https://fzap.manual")).toBe(true);
  });

  it("falha fechada: sessão inexistente, sem base URL, sem cifra ou decifra nula devolve null", async () => {
    expect(await credenciaisDaInstanciaFzap(adminCom(null).db, { organizationId: "org-1", sessionRef: "inst-x" })).toBeNull();
    const semBase = adminCom({ id: "s", fzap_instance_id: "inst", fzap_base_url: null, fzap_token_encrypted: "\\x01" });
    expect(await credenciaisDaInstanciaFzap(semBase.db, { organizationId: "org-1", sessionRef: "inst" })).toBeNull();
    decrypt.mockResolvedValue(null);
    const semDecifra = adminCom({ id: "s", fzap_instance_id: "inst", fzap_base_url: "https://x", fzap_token_encrypted: "\\x01" });
    expect(await credenciaisDaInstanciaFzap(semDecifra.db, { organizationId: "org-1", sessionRef: "inst" })).toBeNull();
  });

  it("modo gerenciado só existe com as duas envs válidas", () => {
    expect(modoGerenciadoFzap()).toBeNull();
    process.env.FZAP_BASE_URL = "https://fzap.admin";
    expect(modoGerenciadoFzap()).toBeNull();
    process.env.FZAP_ADMIN_TOKEN = "tok";
    expect(modoGerenciadoFzap()).toEqual({ baseUrl: "https://fzap.admin", adminToken: "tok" });
    process.env.FZAP_BASE_URL = "http://127.0.0.1:3000";
    expect(modoGerenciadoFzap()).toBeNull();
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-http.test.ts tests/unit/canal-fzap-credenciais.test.ts`
Expected: FAIL — módulos não existem.

- [ ] **Step 3: Implementar `http.ts`**

```ts
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { fetchNoEnderecoConferido } from "@/lib/automation/outbound-fetch";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { z } from "zod";

const RESPOSTA = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.unknown().optional(),
  code: z.number().optional(),
});

export type FzapMotivo =
  | "credencial"
  | "desconectado"
  | "destino_invalido"
  | "desacelerar"
  | "contrato"
  | "rede"
  | "redirecionamento";

export type FzapResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; motivo: FzapMotivo; detalhe: string };

export function normalizarBaseUrl(valor: string): string | null {
  const bruto = valor.trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  try {
    assertSafeOutboundUrl(url.toString());
  } catch {
    return null;
  }
  return bruto;
}

function motivoPorStatus(status: number): FzapMotivo {
  if (status === 401 || status === 403) return "credencial";
  if (status === 409) return "desconectado";
  if (status === 422) return "destino_invalido";
  if (status === 429) return "desacelerar";
  if (status >= 300 && status < 400) return "redirecionamento";
  return "rede";
}

function detalheSeguro(valor: unknown): string {
  const texto = typeof valor === "string" ? valor : "";
  return texto.replace(/(token|authorization|secret)\s*[:=]\s*\S+/gi, "$1=[redigido]").slice(0, 200);
}

export async function fzapRequest<T>(input: {
  baseUrl: string;
  auth: { kind: "instance"; token: string } | { kind: "admin"; token: string };
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FzapResult<T>> {
  const base = normalizarBaseUrl(input.baseUrl);
  if (!base) return { ok: false, status: 0, motivo: "contrato", detalhe: "base_url_invalida" };
  if (!input.auth.token) return { ok: false, status: 0, motivo: "credencial", detalhe: "token_ausente" };
  const destino = `${base}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (input.auth.kind === "instance") headers.token = input.auth.token;
  else headers.Authorization = input.auth.token;
  if (input.body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = {
    method: input.method,
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
    signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    redirect: "manual",
  };
  let res: Response;
  try {
    if (input.fetchImpl) {
      res = await input.fetchImpl(destino, init);
    } else {
      const url = new URL(destino);
      const enderecos = await assertDestinoResolvidoSeguro(url.hostname);
      res = await fetchNoEnderecoConferido(url, init, enderecos);
    }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      motivo: "rede",
      detalhe: err instanceof Error ? err.message.slice(0, 200) : "erro_desconhecido",
    };
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, status: res.status, motivo: "redirecionamento", detalhe: "redirect_recusado" };
  }
  const json = (await res.json().catch(() => null)) as unknown;
  const parsed = RESPOSTA.safeParse(json);
  if (!res.ok) {
    const erro = parsed.success ? (parsed.data.error ?? parsed.data.code) : null;
    return {
      ok: false,
      status: res.status,
      motivo: motivoPorStatus(res.status),
      detalhe: detalheSeguro(erro) || res.statusText.slice(0, 200),
    };
  }
  if (!parsed.success || parsed.data.success !== true) {
    return { ok: false, status: res.status, motivo: "contrato", detalhe: "resposta_sem_sucesso" };
  }
  return { ok: true, status: res.status, data: parsed.data.data as T };
}
```

- [ ] **Step 4: Implementar `credentials.ts`**

```ts
import type { SupabaseClient } from "@supabase/supabase-js";

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

import { ARCHIVED_AT, queryTolerantToMissingArchived } from "../archived";
import { normalizarBaseUrl } from "./http";

export interface CredenciaisFzap {
  channelSessionId: string;
  baseUrl: string;
  token: string;
  instanceId: string | null;
  webhookSecret: string | null;
  webhookId: string | null;
}

/** Só as duas envs válidas habilitam o modo gerenciado; nunca é usado para operar instância. */
export function modoGerenciadoFzap(): { baseUrl: string; adminToken: string } | null {
  const baseUrl = normalizarBaseUrl(process.env.FZAP_BASE_URL ?? "");
  const adminToken = (process.env.FZAP_ADMIN_TOKEN ?? "").trim();
  if (!baseUrl || !adminToken) return null;
  return { baseUrl, adminToken };
}

export async function credenciaisDaInstanciaFzap(
  admin: SupabaseClient,
  lookup: { organizationId: string; sessionRef: string },
): Promise<CredenciaisFzap | null> {
  const { organizationId, sessionRef } = lookup;
  if (!organizationId || !sessionRef) return null;

  const porInstancia = sessionRef.startsWith("http://") || sessionRef.startsWith("https://") ? false : true;
  const base = () => {
    const q = admin
      .from("channel_sessions")
      .select(
        "id, provider, fzap_instance_id, fzap_base_url, fzap_token_encrypted, webhook_secret_encrypted, fzap_webhook_id",
      )
      .eq("organization_id", organizationId)
      .eq("provider", "fzap");
    return porInstancia ? q.eq("fzap_instance_id", sessionRef) : q.eq("fzap_base_url", sessionRef);
  };
  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error) throw new Error(`fzap_creds_lookup_failed: ${error.code ?? "sem_codigo"}`);
  const linha = data as {
    id: string;
    provider: string;
    fzap_instance_id: string | null;
    fzap_base_url: string | null;
    fzap_token_encrypted: unknown;
    webhook_secret_encrypted: unknown;
    fzap_webhook_id: string | null;
  } | null;
  if (!linha || linha.provider !== "fzap" || !linha.fzap_token_encrypted || !linha.fzap_base_url) return null;
  const baseUrl = normalizarBaseUrl(linha.fzap_base_url);
  if (!baseUrl) return null;
  const token = await decryptWebhookSecret(admin, linha.fzap_token_encrypted as string);
  if (!token) return null;
  const webhookSecret = linha.webhook_secret_encrypted
    ? await decryptWebhookSecret(admin, linha.webhook_secret_encrypted as string)
    : null;
  return {
    channelSessionId: linha.id,
    baseUrl,
    token,
    instanceId: linha.fzap_instance_id,
    webhookSecret,
    webhookId: linha.fzap_webhook_id,
  };
}
```

- [ ] **Step 5: Rodar os testes**

Run: `pnpm vitest run tests/unit/canal-fzap-http.test.ts tests/unit/canal-fzap-credenciais.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/channels/fzap/http.ts lib/channels/fzap/credentials.ts tests/unit/canal-fzap-http.test.ts tests/unit/canal-fzap-credenciais.test.ts
git commit -m "feat(canais): cliente HTTP e credenciais do FZAP"
```

---

### Task 5: Parser puro do webhook, autenticação e redação

**Files:**
- Create: `lib/channels/fzap/webhook.ts`
- Test: `tests/unit/canal-fzap-webhook.test.ts`
- Modify: `lib/channels/arquivo-de-webhook.ts` (redação + header proibido)
- Test: `tests/unit/arquivo-de-webhook.test.ts` (adicionar caso FZAP se não existir)

**Interfaces:**
- `lerEntregaFzap(rawBody: string, headers: Headers): LeituraFzap`
  - aceita JSON `{ type, event, ...extras, token }` e form-urlencoded `jsonData`, `type`, `token`, `instanceName`, `file`;
  - também aceita o envelope descrito em `webhook.md` (`{ event, timestamp, instanceId, data }`) **somente** quando `event` é string e `data` é objeto;
  - devolve `{ ok: true; envelope: FzapEnvelope } | { ok: false; motivo: "json_invalido" | "contrato"; campos: string[] }`;
  - `FzapEnvelope = { tipo: FzapEventType; evento: Record<string, unknown>; extras: Record<string, unknown>; token: string | null; instanceName: string | null; raw: Record<string, unknown> }`;
  - `FzapEventType = "Message" | "Receipt" | "ReadReceipt" | "Connected" | "Disconnected" | "MediaRetry" | "desconhecido"`.
- `verifyFzapInbound(input: { rawBody: string; headers: Headers; secret: string | null; instanceToken?: string | null; aceitaTokenDoCorpo?: boolean }): boolean`
  - compara `x-fzap-secret` contra `secret` com `timingSafeEqual` (fail-closed se secret vazio/curto ou header ausente);
  - `aceitaTokenDoCorpo` default `false`; só quando `true` e header ausente, compara campo `token` do envelope com `instanceToken` em tempo constante.
- `redigirEntregaFzap(rawBody: string, headers: Headers): { rawBody: string; headers: Record<string, string> }`
  - remove `x-fzap-secret`/`token`/`authorization` dos headers;
  - em JSON ou form-urlencoded, substitui valores de `token`, `secret`, `authorization` por `[redigido]` sem quebrar o envelope;
  - devolve headers como objeto sanitizado no mesmo formato de `cabecalhosSeguros`.

- [ ] **Step 1: Escrever o teste falho**

`tests/unit/canal-fzap-webhook.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
  lerEntregaFzap,
  redigirEntregaFzap,
  verifyFzapInbound,
} from "@/lib/channels/fzap/webhook";

const SEGREDO = "s".repeat(32);
const TOKEN_INST = "t".repeat(24);

function headers(extra: Record<string, string> = {}) {
  return new Headers(extra);
}

describe("parser FZAP — dois envelopes documentados e recusa visível", () => {
  it("aceita JSON {type, event, extras, token} e classifica Message", () => {
    const raw = JSON.stringify({
      type: "Message",
      token: TOKEN_INST,
      event: { Info: { ID: "ABC", Chat: "5511999@s.whatsapp.net", IsFromMe: false }, Message: { conversation: "oi" } },
      base64: "dGVzdGU=",
      mimeType: "image/png",
    });
    const r = lerEntregaFzap(raw, new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Message");
      expect(r.envelope.token).toBe(TOKEN_INST);
      expect(r.envelope.extras.base64).toBe("dGVzdGU=");
      expect(r.envelope.evento.Info).toBeTruthy();
    }
  });

  it("aceita form-urlencoded com jsonData/type/token/instanceName/file", () => {
    const form = new URLSearchParams({
      type: "Receipt",
      token: TOKEN_INST,
      instanceName: "inst",
      jsonData: JSON.stringify({ ID: "MSG1", Chat: "5511@s.whatsapp.net", ReceiptType: "delivered" }),
    });
    const r = lerEntregaFzap(form.toString(), headers({ "content-type": "application/x-www-form-urlencoded" }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Receipt");
      expect(r.envelope.evento.ID).toBe("MSG1");
      expect(r.envelope.instanceName).toBe("inst");
    }
  });

  it("aceita o segundo envelope documentado {event, timestamp, instanceId, data}", () => {
    const raw = JSON.stringify({
      event: "Message",
      timestamp: "2026-12-23T12:00:00Z",
      instanceId: "inst-1",
      data: { message: { id: "ABC" } },
    });
    const r = lerEntregaFzap(raw, new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.envelope.tipo).toBe("Message");
      expect(r.envelope.evento.id).toBe("ABC");
    }
  });

  it("evento fora da lista vira 'desconhecido' (observável, sem quebrar) e envelope sem forma é contrato violado", () => {
    const r = lerEntregaFzap(JSON.stringify({ type: "Presence", event: {} }), new Headers());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.envelope.tipo).toBe("desconhecido");
    const ruim = lerEntregaFzap(JSON.stringify({ nada: true }), new Headers());
    expect(ruim.ok).toBe(false);
    if (!ruim.ok) {
      expect(ruim.motivo).toBe("contrato");
      expect(ruim.campos.length).toBeGreaterThan(0);
    }
    const invalido = lerEntregaFzap("isto não é json", new Headers());
    expect(invalido.ok).toBe(false);
    if (!invalido.ok) expect(invalido.motivo).toBe("json_invalido");
  });
});

describe("autenticação FZAP — tempo constante e fallback condicionado", () => {
  const raw = JSON.stringify({ type: "Message", token: TOKEN_INST, event: {} });

  it("aceita x-fzap-secret igual e recusa diferente/ausente/segredo vazio", () => {
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": SEGREDO }), secret: SEGREDO })).toBe(true);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "x".repeat(32) }), secret: SEGREDO })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers(), secret: SEGREDO })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "" }), secret: null })).toBe(false);
    expect(verifyFzapInbound({ rawBody: raw, headers: headers({ "x-fzap-secret": "curto" }), secret: "curto" })).toBe(false);
  });

  it("fallback pelo token do corpo fica DESLIGADO por padrão e só aceita quando ligado + igual ao token da instância", () => {
    expect(
      verifyFzapInbound({ rawBody: raw, headers: headers(), secret: SEGREDO, instanceToken: TOKEN_INST }),
    ).toBe(false);
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers(),
        secret: SEGREDO,
        instanceToken: TOKEN_INST,
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(true);
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers(),
        secret: SEGREDO,
        instanceToken: "outro-token-de-teste",
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(false);
    // Com header presente mas errado, o fallback NÃO salva.
    expect(
      verifyFzapInbound({
        rawBody: raw,
        headers: headers({ "x-fzap-secret": "x".repeat(32) }),
        secret: SEGREDO,
        instanceToken: TOKEN_INST,
        aceitaTokenDoCorpo: true,
      }),
    ).toBe(false);
  });
});

describe("redação antes de arquivar", () => {
  it("remove token/segredo do JSON e do form e tira x-fzap-secret dos headers", () => {
    const rawJson = JSON.stringify({ type: "Message", token: TOKEN_INST, event: { segredo: "ok" } });
    const r1 = redigirEntregaFzap(rawJson, headers({ "x-fzap-secret": SEGREDO, "content-type": "application/json" }));
    expect(r1.rawBody).not.toContain(TOKEN_INST);
    expect(r1.headers["x-fzap-secret"]).toBeUndefined();
    expect(JSON.parse(r1.rawBody).token).toBe("[redigido]");
    expect(JSON.parse(r1.rawBody).event.segredo).toBe("ok");

    const form = new URLSearchParams({ type: "Message", token: TOKEN_INST, jsonData: "{}" }).toString();
    const r2 = redigirEntregaFzap(form, headers({ "content-type": "application/x-www-form-urlencoded" }));
    expect(r2.rawBody).not.toContain(TOKEN_INST);
    expect(new URLSearchParams(r2.rawBody).get("token")).toBe("[redigido]");
    expect(new URLSearchParams(r2.rawBody).get("type")).toBe("Message");
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-webhook.test.ts`
Expected: FAIL — módulo não existe.

- [ ] **Step 3: Implementar `lib/channels/fzap/webhook.ts`**

Implemente com Zod e `node:crypto`:

```ts
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";

export type FzapEventType =
  | "Message"
  | "Receipt"
  | "ReadReceipt"
  | "Connected"
  | "Disconnected"
  | "MediaRetry"
  | "desconhecido";

const TIPOS: readonly FzapEventType[] = [
  "Message",
  "Receipt",
  "ReadReceipt",
  "Connected",
  "Disconnected",
  "MediaRetry",
];

export interface FzapEnvelope {
  tipo: FzapEventType;
  evento: Record<string, unknown>;
  extras: Record<string, unknown>;
  token: string | null;
  instanceName: string | null;
  raw: Record<string, unknown>;
}

export type LeituraFzap =
  | { ok: true; envelope: FzapEnvelope }
  | { ok: false; motivo: "json_invalido" | "contrato"; campos: string[] };

const objeto = z.record(z.string(), z.unknown());

function classificar(tipo: unknown): FzapEventType {
  return typeof tipo === "string" && (TIPOS as readonly string[]).includes(tipo)
    ? (tipo as FzapEventType)
    : "desconhecido";
}

function extrairExtras(raw: Record<string, unknown>): Record<string, unknown> {
  const { type: _t, event: _e, token: _tok, instanceName: _i, ...resto } = raw;
  return resto;
}

export function lerEntregaFzap(rawBody: string, headers: Headers): LeituraFzap {
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  const pareceForm =
    contentType.includes("application/x-www-form-urlencoded") ||
    (!rawBody.trimStart().startsWith("{") && /(^|&)jsonData=/.test(rawBody));

  if (pareceForm) {
    const form = new URLSearchParams(rawBody);
    const jsonData = form.get("jsonData");
    if (!jsonData) return { ok: false, motivo: "contrato", campos: ["jsonData"] };
    let evento: unknown;
    try {
      evento = JSON.parse(jsonData);
    } catch {
      return { ok: false, motivo: "json_invalido", campos: ["jsonData"] };
    }
    if (!objeto.safeParse(evento).success) return { ok: false, motivo: "contrato", campos: ["jsonData"] };
    const tipo = classificar(form.get("type"));
    return {
      ok: true,
      envelope: {
        tipo,
        evento: evento as Record<string, unknown>,
        extras: { ...(form.get("file") ? { file: form.get("file") } : {}) },
        token: form.get("token"),
        instanceName: form.get("instanceName"),
        raw: Object.fromEntries(form.entries()),
      },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { ok: false, motivo: "json_invalido", campos: ["rawBody"] };
  }
  if (!objeto.safeParse(json).success) return { ok: false, motivo: "contrato", campos: ["rawBody"] };
  const raw = json as Record<string, unknown>;

  // Envelope A: { type, event, ...extras, token }
  if (typeof raw.type === "string" && raw.event !== undefined) {
    if (!objeto.safeParse(raw.event).success) return { ok: false, motivo: "contrato", campos: ["event"] };
    return {
      ok: true,
      envelope: {
        tipo: classificar(raw.type),
        evento: raw.event as Record<string, unknown>,
        extras: extrairExtras(raw),
        token: typeof raw.token === "string" && raw.token ? raw.token : null,
        instanceName: typeof raw.instanceName === "string" ? raw.instanceName : null,
        raw,
      },
    };
  }

  // Envelope B (webhook.md): { event, timestamp, instanceId, data }
  if (typeof raw.event === "string" && objeto.safeParse(raw.data).success) {
    return {
      ok: true,
      envelope: {
        tipo: classificar(raw.event),
        evento: raw.data as Record<string, unknown>,
        extras: extrairExtras(raw),
        token: typeof raw.token === "string" && raw.token ? raw.token : null,
        instanceName: typeof raw.instanceId === "string" ? raw.instanceId : null,
        raw,
      },
    };
  }

  return { ok: false, motivo: "contrato", campos: ["type", "event"] };
}

function iguaisEmTempoConstante(a: string, b: string): boolean {
  if (a.length < 16 || b.length < 16) return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Hipótese de desenho: o FZAP entrega `headers` customizados no POST. Enquanto a
 * Task 12 não medir, o fallback pelo `token` do corpo fica DESLIGADO.
 */
export const FZAP_ACEITA_TOKEN_DO_CORPO = false;

export function verifyFzapInbound(input: {
  rawBody: string;
  headers: Headers;
  secret: string | null;
  instanceToken?: string | null;
  aceitaTokenDoCorpo?: boolean;
}): boolean {
  const secret = input.secret ?? "";
  if (secret.length < 16) return false;
  const header = input.headers.get("x-fzap-secret");
  if (header !== null) return iguaisEmTempoConstante(header, secret);
  if (!input.aceitaTokenDoCorpo) return false;
  const token = input.instanceToken ?? "";
  if (token.length < 16) return false;
  const leitura = lerEntregaFzap(input.rawBody, input.headers);
  if (!leitura.ok || !leitura.envelope.token) return false;
  return iguaisEmTempoConstante(leitura.envelope.token, token);
}

const CHAVES_SENSIVEIS = new Set(["token", "secret", "authorization", "x-fzap-secret"]);

function redigirObjeto(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(redigirObjeto);
  if (!valor || typeof valor !== "object") return valor;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
    out[k] = CHAVES_SENSIVEIS.has(k.toLowerCase()) && typeof v === "string" ? "[redigido]" : redigirObjeto(v);
  }
  return out;
}

export function redigirEntregaFzap(
  rawBody: string,
  headers: Headers,
): { rawBody: string; headers: Record<string, string> } {
  const headersSeguros: Record<string, string> = {};
  headers.forEach((valor, chave) => {
    const baixa = chave.toLowerCase();
    if (CHAVES_SENSIVEIS.has(baixa)) return;
    headersSeguros[chave] = valor;
  });
  const contentType = (headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded") || (!rawBody.trimStart().startsWith("{") && /(^|&)jsonData=/.test(rawBody))) {
    const form = new URLSearchParams(rawBody);
    for (const chave of Array.from(form.keys())) {
      if (CHAVES_SENSIVEIS.has(chave.toLowerCase())) form.set(chave, "[redigido]");
    }
    const jd = form.get("jsonData");
    if (jd) {
      try {
        form.set("jsonData", JSON.stringify(redigirObjeto(JSON.parse(jd))));
      } catch {
        // corpo inválido é preservado como veio; só token/segredo do form são redigidos
      }
    }
    return { rawBody: form.toString(), headers: headersSeguros };
  }
  try {
    return { rawBody: JSON.stringify(redigirObjeto(JSON.parse(rawBody))), headers: headersSeguros };
  } catch {
    return { rawBody, headers: headersSeguros };
  }
}
```

- [ ] **Step 4: Integrar redação no arquivo do webhook**

Em `lib/channels/arquivo-de-webhook.ts`:
- importe `redigirEntregaFzap` de `./fzap/webhook` (permitido: dentro de `lib/channels/`);
- em `PROIBIDOS`, acrescente `"x-fzap-secret"` e `"token"` (header `token` é credencial em algumas chamadas; não precisa gravar);
- em `abrirArquivoDoWebhook`, antes de parsear/gravar:
```ts
  const entrega =
    entrada.provider === "fzap"
      ? redigirEntregaFzap(entrada.rawBody, entrada.headers)
      : { rawBody: entrada.rawBody, headers: cabecalhosSeguros(entrada.headers) };
```
Use `entrega.rawBody` em `raw_body` e no `JSON.parse(entrega.rawBody)` para `payload_parsed`; use `entrega.headers` para `headers` (para FZAP já sanitizado; para os outros, `cabecalhosSeguros`). Mantenha o resto igual.

Acrescente um teste em `tests/unit/arquivo-de-webhook.test.ts` (seguindo o mock de admin existente): chamando `abrirArquivoDoWebhook` com `provider: "fzap"`, `rawBody` contendo `token` e header `x-fzap-secret`, o insert enviado a `webhook_events_log` não contém o token nem o segredo, e `payload_parsed.token === "[redigido]"`.

- [ ] **Step 5: Rodar os testes**

Run: `pnpm vitest run tests/unit/canal-fzap-webhook.test.ts tests/unit/arquivo-de-webhook.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/channels/fzap/webhook.ts lib/channels/arquivo-de-webhook.ts tests/unit/canal-fzap-webhook.test.ts tests/unit/arquivo-de-webhook.test.ts
git commit -m "feat(canais): parser, autenticação e redação do webhook FZAP"
```

---

### Task 6: Ingestão FZAP no seam de entrada

**Files:**
- Create: `lib/channels/fzap/inbound.ts`
- Modify: `lib/channels/inbound.ts`
- Test: `tests/unit/canal-fzap-inbound.test.ts`

**Interfaces:**
- `ingerirEnvelopeFzap(admin, input: { organizationId; channelSessionId; envelope: FzapEnvelope }): Promise<{ status: "ingested" | "duplicate" | "ignored"; conversationId?: string; messageId?: string; reason?: string }>`
- Helpers internos exportados para teste puro: `telefoneDoJid(jid: string | null | undefined): string | null`, `extrairMensagemFzap(evento: Record<string, unknown>, extras: Record<string, unknown>): MensagemFzap | null`
  - `MensagemFzap = { id: string; chatJid: string; autorJid: string; fromMe: boolean; texto: string | null; tipo: "text" | "image" | "audio" | "video" | "document" | "reaction"; mime: string | null; fileName: string | null; base64: string | null; url: string | null; legenda: string | null; timestamp: string }`
- Em `lib/channels/inbound.ts`:
  - `acceptsInboundWebhook`: inclui `fzap`;
  - `verifyInboundWebhookSignature`: ramo FZAP chama `verifyFzapInbound` com `secret`; `instanceToken` e `aceitaTokenDoCorpo: false` (constante `FZAP_ACEITA_TOKEN_DO_CORPO` exportada de `fzap/webhook.ts`, mudada só na Task 12 após medição);
  - `handleInboundWebhook`: `case CHANNEL_PROVIDER_FZAP: return fzapInbound(admin, input);` onde `fzapInbound` confere assinatura de novo e chama `ingerirEnvelopeFzap`.
  - No `fzapInbound`, ler envelope; se `ok: false` devolver `code: "contrato_violado"`/`"invalid_json"`; se `tipo === "desconhecido"` devolver `{ ok: true, body: { status: "ignored", reason: "evento_desconhecido" } }` (fica registrado no arquivo como processed com reason); para `Message` chamar `ingerirEnvelopeFzap`; para `Receipt`/`ReadReceipt` chamar `aplicarReciboFzap`; `Connected`/`Disconnected` chamar `aplicarEstadoFzap`; `MediaRetry` devolver `ignored` com reason `media_retry_observado`.

- [ ] **Step 1: Escrever o teste falho**

`tests/unit/canal-fzap-inbound.test.ts` deve cobrir (com mocks de `createAdminClient`/Supabase como em `tests/unit/channel-sms-ingest.test.ts` ou com fake em memória que registra inserts):

```ts
import { describe, expect, it } from "vitest";

import { extrairMensagemFzap, telefoneDoJid } from "@/lib/channels/fzap/inbound";

describe("parser de payload FZAP para a ingestão", () => {
  it("extrai telefone de JID de usuário e ignora grupo/newsletter", () => {
    expect(telefoneDoJid("5511999998888@s.whatsapp.net")).toBe("+5511999998888");
    expect(telefoneDoJid("5511999998888:12@s.whatsapp.net")).toBe("+5511999998888");
    expect(telefoneDoJid("123@g.us")).toBeNull();
    expect(telefoneDoJid("123@newsletter")).toBeNull();
    expect(telefoneDoJid(null)).toBeNull();
  });

  it("extrai texto de Message com Info/Message PascalCase e camelCase", () => {
    const a = extrairMensagemFzap(
      {
        Info: { ID: "M1", Chat: "5511999@s.whatsapp.net", Sender: "5511999@s.whatsapp.net", IsFromMe: false, Timestamp: 1735000000 },
        Message: { conversation: "olá" },
      },
      {},
    );
    expect(a).toMatchObject({ id: "M1", texto: "olá", tipo: "text", fromMe: false, timestamp: "2024-12-23T23:06:40.000Z" });

    const b = extrairMensagemFzap(
      {
        info: { id: "M2", chat: "5511999@s.whatsapp.net", sender: "5511999@s.whatsapp.net", fromMe: false },
        message: { extendedTextMessage: { text: "oi camel" } },
      },
      {},
    );
    expect(b).toMatchObject({ id: "M2", texto: "oi camel", tipo: "text" });
  });

  it("extrai imagem/áudio/documento/vídeo com legenda, mime, nome e mídia por base64 ou URL dos extras", () => {
    const img = extrairMensagemFzap(
      {
        Info: { ID: "M3", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { imageMessage: { caption: "foto", mimetype: "image/jpeg", fileName: "a.jpg" } },
      },
      { base64: "QUJD", mimeType: "image/jpeg" },
    );
    expect(img).toMatchObject({ tipo: "image", legenda: "foto", mime: "image/jpeg", fileName: "a.jpg", base64: "QUJD" });

    const audio = extrairMensagemFzap(
      {
        Info: { ID: "M4", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true } },
      },
      { downloadURL: "https://media.exemplo/audio.ogg" },
    );
    expect(audio).toMatchObject({ tipo: "audio", url: "https://media.exemplo/audio.ogg" });

    const doc = extrairMensagemFzap(
      {
        Info: { ID: "M5", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { documentMessage: { fileName: "contrato.pdf", mimetype: "application/pdf", caption: "segue" } },
      },
      {},
    );
    expect(doc).toMatchObject({ tipo: "document", fileName: "contrato.pdf", legenda: "segue" });

    const video = extrairMensagemFzap(
      {
        Info: { ID: "M6", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { videoMessage: { mimetype: "video/mp4", caption: "clipe" } },
      },
      {},
    );
    expect(video).toMatchObject({ tipo: "video", legenda: "clipe" });
  });

  it("não transforma grupo nem reação em mensagem comum", () => {
    expect(
      extrairMensagemFzap(
        { Info: { ID: "M7", Chat: "123@g.us", IsFromMe: false }, Message: { conversation: "oi" } },
        {},
      ),
    ).toBeNull();
    const reac = extrairMensagemFzap(
      {
        Info: { ID: "M8", Chat: "5511999@s.whatsapp.net", IsFromMe: false },
        Message: { reactionMessage: { key: { ID: "M1" }, text: "👍" } },
      },
      {},
    );
    expect(reac).toMatchObject({ tipo: "reaction", texto: "👍", id: "M8" });
  });
});
```

Acrescente casos de integração da ingestão (com fake de admin): mensagem de texto vira contato/conversa/mensagem e chama `aplicarEfeitosPosEntrada`; reentrega com `23505` devolve `duplicate`; `fromMe` vira eco/ignorado sem criar mensagem inbound; Receipt/ReadReceipt atualiza `delivered_at`/`read_at` uma vez; reação usa `gravarReacaoDeMensagem`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-inbound.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `lib/channels/fzap/inbound.ts`**

```ts
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { encontrarContatoPorTelefone } from "../contato-por-telefone";
import { marcarConversaComMensagem } from "../marcar-conversa";
import { canonicalPhoneBR } from "../phone-variants";
import { aplicarEfeitosPosEntrada } from "../pos-entrada";
import { gravarReacaoDeMensagem } from "../reacao";
import type { FzapEnvelope } from "./webhook";

export const CANAL_FZAP = "whatsapp";

export function telefoneDoJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const [local, dominio] = jid.trim().split("@");
  if (!local || !dominio) return null;
  if (dominio !== "s.whatsapp.net" && dominio !== "c.us") return null;
  const digitos = local.split(":")[0]!.replace(/[^0-9]/g, "");
  if (digitos.length < 8) return null;
  return `+${digitos}`;
}

export interface MensagemFzap {
  id: string;
  chatJid: string;
  autorJid: string;
  fromMe: boolean;
  texto: string | null;
  tipo: "text" | "image" | "audio" | "video" | "document" | "reaction";
  mime: string | null;
  fileName: string | null;
  base64: string | null;
  url: string | null;
  legenda: string | null;
  timestamp: string;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function dataIso(timestamp: unknown, agora = new Date()): string {
  if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
    const segundos = timestamp > 1e12 ? timestamp / 1000 : timestamp;
    const d = new Date(segundos * 1000);
    return Number.isNaN(d.getTime()) ? agora.toISOString() : d.toISOString();
  }
  if (typeof timestamp === "string" && !Number.isNaN(Date.parse(timestamp))) {
    return new Date(timestamp).toISOString();
  }
  return agora.toISOString();
}

export function extrairMensagemFzap(
  evento: Record<string, unknown>,
  extras: Record<string, unknown>,
): MensagemFzap | null {
  const info = obj(evento.Info) ?? obj(evento.info);
  const message = obj(evento.Message) ?? obj(evento.message);
  if (!info || !message) return null;
  const chatJid = str(info.Chat) ?? str(info.chat);
  if (!chatJid || !telefoneDoJid(chatJid)) return null; // grupos/newsletters fora da v1
  const id = str(info.ID) ?? str(info.id) ?? str(evento.id);
  if (!id) return null;
  const fromMe = Boolean(info.IsFromMe ?? info.fromMe);
  const autorJid = str(info.Sender) ?? str(info.sender) ?? chatJid;
  const timestamp = dataIso(info.Timestamp ?? info.timestamp ?? extras.timestamp);
  const base = { id, chatJid, autorJid, fromMe, timestamp };
  const midia = (tipo: MensagemFzap["tipo"], campo: Record<string, unknown>) => ({
    ...base,
    tipo,
    texto: str(campo.caption) ?? null,
    legenda: str(campo.caption) ?? null,
    mime: str(campo.mimetype) ?? str(extras.mimeType),
    fileName: str(campo.fileName) ?? str(extras.fileName),
    base64: str(extras.base64),
    url: str(extras.downloadURL) ?? str(extras.url),
  });

  if (message.conversation !== undefined) {
    return { ...base, tipo: "text", texto: str(message.conversation), legenda: null, mime: null, fileName: null, base64: null, url: null };
  }
  const extended = obj(message.extendedTextMessage);
  if (extended) {
    return { ...base, tipo: "text", texto: str(extended.text), legenda: null, mime: null, fileName: null, base64: null, url: null };
  }
  const img = obj(message.imageMessage);
  if (img) return midia("image", img);
  const aud = obj(message.audioMessage);
  if (aud) return midia("audio", aud);
  const doc = obj(message.documentMessage);
  if (doc) return midia("document", doc);
  const vid = obj(message.videoMessage);
  if (vid) return midia("video", vid);
  const react = obj(message.reactionMessage);
  if (react) {
    const key = obj(react.key);
    return {
      ...base,
      id,
      tipo: "reaction",
      texto: str(react.text),
      legenda: null,
      mime: null,
      fileName: null,
      base64: null,
      url: null,
      // alvo da reação vai em metadata pelo chamador
      ...(key ? { alvoId: str(key.ID) ?? str(key.id) } : {}),
    } as MensagemFzap & { alvoId?: string | null };
  }
  return null;
}
```

Para a ingestão completa (o arquivo precisa conter estas funções; implemente de verdade, sem atalho):

```ts
export type ResultadoFzap =
  | { status: "ingested"; conversationId: string; messageId?: string }
  | { status: "duplicate"; conversationId?: string }
  | { status: "ignored"; reason: string };

async function contatoDoTelefone(admin: SupabaseClient, organizationId: string, telefone: string): Promise<string> {
  const existente = await encontrarContatoPorTelefone(admin, organizationId, telefone);
  if (existente) return existente.id;
  const phone = canonicalPhoneBR(telefone);
  const { data, error } = await admin
    .from("contacts")
    .insert({
      organization_id: organizationId,
      phone_number: phone,
      source: "whatsapp",
      consent: {},
      tags: [],
      source_metadata: { fzap_from: telefone },
    })
    .select("id")
    .single();
  if (error?.code === "23505") {
    const vencedor = await encontrarContatoPorTelefone(admin, organizationId, telefone);
    if (!vencedor) throw new Error("fzap_contact_race_failed");
    return vencedor.id;
  }
  if (error || !data) throw new Error(`fzap_contact_create_failed: ${error?.code ?? ""}`.trim());
  return (data as { id: string }).id;
}

async function conversaDoFzap(
  admin: SupabaseClient,
  input: { organizationId: string; contactId: string; channelSessionId: string },
): Promise<string> {
  const { data, error } = await admin.rpc("fn_upsert_wa_conversation" as never, {
    p_org: input.organizationId,
    p_contact: input.contactId,
    p_session: input.channelSessionId,
  } as never);
  if (error || !data) throw new Error("fzap_conversation_upsert_failed");
  return data as string;
}

function referenciaDeMidia(id: string): string {
  return `fzap-media:${id}`;
}

async function pedirPersistenciaDaMidia(
  admin: SupabaseClient,
  input: { organizationId: string; conversationId: string; messageId: string },
): Promise<void> {
  await admin.rpc("fn_emit_event" as never, {
    p_organization_id: input.organizationId,
    p_event_type: "media_persist",
    p_payload: {
      message_id: input.messageId,
      conversation_id: input.conversationId,
      source: "media_persist",
    },
  } as never);
}

export async function ingerirMensagemFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; msg: MensagemFzap },
): Promise<ResultadoFzap> {
  const { organizationId, channelSessionId, msg } = input;
  if (msg.tipo === "reaction") {
    const alvo = (msg as MensagemFzap & { alvoId?: string | null }).alvoId;
    if (!alvo) return { status: "ignored", reason: "reacao_sem_alvo" };
    const r = await gravarReacaoDeMensagem(admin, {
      organizationId,
      channelSessionId,
      externalId: msg.id,
      alvoExternalId: alvo,
      candidatosDoAlvo: [alvo, `me:${alvo}`, `fzap:${alvo}`],
      sufixoDoAlvo: null,
      emoji: msg.texto,
      author: msg.autorJid,
      direction: msg.fromMe ? "outbound" : "inbound",
      sentAt: msg.timestamp,
      sentVia: msg.fromMe ? "user" : null,
      canal: "fzap",
    });
    if (r.status === "duplicada") return { status: "duplicate", conversationId: r.conversationId };
    if (r.status === "gravada" || r.status === "removida") return { status: "ingested", conversationId: r.conversationId, messageId: r.messageId ?? undefined };
    return { status: "ignored", reason: r.status === "sem_alvo" ? "reacao_sem_alvo" : "reacao_falhou" };
  }

  const remetente = msg.fromMe ? msg.chatJid : msg.autorJid;
  const telefone = telefoneDoJid(remetente);
  if (!telefone) return { status: "ignored", reason: "remetente_sem_telefone" };
  const contactId = await contatoDoTelefone(admin, organizationId, telefone);
  const conversationId = await conversaDoFzap(admin, { organizationId, contactId, channelSessionId });

  const temMidia = msg.tipo !== "text";
  const { data, error } = await admin
    .from("messages")
    .insert({
      organization_id: organizationId,
      conversation_id: conversationId,
      contact_id: contactId,
      channel_session_id: channelSessionId,
      external_id: msg.id,
      direction: msg.fromMe ? "outbound" : "inbound",
      status: msg.fromMe ? "sent" : "delivered",
      sent_at: msg.timestamp,
      type: msg.tipo,
      body: temMidia ? msg.legenda ?? null : msg.texto,
      ...(temMidia
        ? {
            media_url: msg.base64 ? `data:${msg.mime ?? "application/octet-stream"};base64,${msg.base64}` : msg.url ? referenciaDeMidia(msg.id) : null,
            media_mime: msg.mime,
            metadata: {
              ...(msg.fileName ? { file_name: msg.fileName } : {}),
              ...(msg.url ? { fzap_media_url: msg.url } : {}),
              ...(msg.base64 ? { fzap_media_inline: true } : {}),
            },
          }
        : { metadata: {} }),
    })
    .select("id")
    .maybeSingle();
  if (error?.code === "23505") return { status: "duplicate", conversationId };
  if (error || !data) throw new Error(`fzap_ingest_insert_failed: ${error?.message ?? "sem id"}`);
  const messageId = (data as { id: string }).id;

  if (temMidia && msg.url && !msg.base64) {
    await pedirPersistenciaDaMidia(admin, { organizationId, conversationId, messageId });
  }

  // Eco do próprio envio não carimba a conversa como mensagem recebida do cliente.
  if (!msg.fromMe) {
    await marcarConversaComMensagem(admin, {
      organizationId,
      conversationId,
      direction: "inbound",
      preview: (msg.texto ?? (temMidia ? "[mídia]" : "")).slice(0, 200),
      at: msg.timestamp,
      canal: CANAL_FZAP,
    });
    await aplicarEfeitosPosEntrada(admin, {
      organizationId,
      contactId,
      conversationId,
      messageId,
      channelSessionId,
      texto: msg.texto ?? msg.legenda ?? null,
      nomeDoContato: null,
      origem: "fzap_webhook",
      canal: CANAL_FZAP,
    });
  }

  return { status: "ingested", conversationId, messageId };
}

export async function aplicarReciboFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; evento: Record<string, unknown>; lido: boolean },
): Promise<ResultadoFzap> {
  const id = str(input.evento.ID) ?? str(input.evento.id);
  if (!id) return { status: "ignored", reason: "recibo_sem_id" };
  const agora = new Date().toISOString();
  const tipo = str(input.evento.ReceiptType) ?? str(input.evento.type) ?? str(input.evento.Type);
  const lido = input.lido || tipo === "read" || tipo === "read-self";
  const entregue = lido || tipo === "delivered" || tipo === "delivery";
  const patch: Record<string, unknown> = { status: "sent", updated_at: agora };
  if (entregue) patch.delivered_at = agora;
  if (lido) patch.read_at = agora;
  const { data, error } = await admin
    .from("messages")
    .update(patch)
    .eq("organization_id", input.organizationId)
    .eq("channel_session_id", input.channelSessionId)
    .eq("external_id", id)
    .eq("direction", "outbound")
    .is(lido ? "read_at" : "delivered_at", null)
    .select("id");
  if (error) throw new Error(`fzap_receipt_update_failed: ${error.message}`);
  return (data ?? []).length > 0 ? { status: "ingested" } : { status: "ignored", reason: "recibo_repetido_ou_desconhecido" };
}

export async function aplicarEstadoFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; conectado: boolean; evento: Record<string, unknown> },
): Promise<ResultadoFzap> {
  const patch = input.conectado
    ? { status: "STARTING", status_reason: null, updated_at: new Date().toISOString() }
    : { status: "STOPPED", status_reason: "fzap_desconectado", updated_at: new Date().toISOString() };
  const { error } = await admin
    .from("channel_sessions")
    .update(patch)
    .eq("organization_id", input.organizationId)
    .eq("id", input.channelSessionId);
  if (error) throw new Error(`fzap_state_update_failed: ${error.message}`);
  return { status: "ingested" };
}

export async function ingerirEnvelopeFzap(
  admin: SupabaseClient,
  input: { organizationId: string; channelSessionId: string; envelope: FzapEnvelope },
): Promise<ResultadoFzap> {
  const { envelope } = input;
  if (envelope.tipo === "Message") {
    const msg = extrairMensagemFzap(envelope.evento, envelope.extras);
    if (!msg) return { status: "ignored", reason: "mensagem_fora_do_contrato" };
    return ingerirMensagemFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      msg,
    });
  }
  if (envelope.tipo === "Receipt" || envelope.tipo === "ReadReceipt") {
    return aplicarReciboFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      evento: envelope.evento,
      lido: envelope.tipo === "ReadReceipt",
    });
  }
  if (envelope.tipo === "Connected" || envelope.tipo === "Disconnected") {
    return aplicarEstadoFzap(admin, {
      organizationId: input.organizationId,
      channelSessionId: input.channelSessionId,
      conectado: envelope.tipo === "Connected",
      evento: envelope.evento,
    });
  }
  return { status: "ignored", reason: envelope.tipo === "MediaRetry" ? "media_retry_observado" : "evento_desconhecido" };
}
```

> Nota de contrato: o formato exato de `Receipt`/`ReadReceipt` e dos campos de mídia será congelado na Task 12 com amostras reais. Até lá estes campos são lidos em camelCase/PascalCase documentados, e os testes acima fixam o contrato documentado.

- [ ] **Step 4: Ligar no seam de entrada**

Em `lib/channels/inbound.ts`:
- importe `CHANNEL_PROVIDER_FZAP` de `./capabilities` (ou defina se ainda não exportado no barrel), e `ingerirEnvelopeFzap`/`aplicarEstadoFzap`/`aplicarReciboFzap`, `lerEntregaFzap`, `verifyFzapInbound`, `FZAP_ACEITA_TOKEN_DO_CORPO` de `./fzap/webhook`/`./fzap/inbound`.
- `acceptsInboundWebhook`: some `provider === CHANNEL_PROVIDER_FZAP`.
- Em `verifyInboundWebhookSignature`, antes do fallback final do Zernio:
```ts
  if (provider === CHANNEL_PROVIDER_FZAP) {
    return verifyFzapInbound({
      rawBody: raw,
      headers,
      secret,
      aceitaTokenDoCorpo: FZAP_ACEITA_TOKEN_DO_CORPO,
    });
  }
```
- Em `handleInboundWebhook`, `case CHANNEL_PROVIDER_FZAP: return fzapInbound(admin, input);`
- Implemente:
```ts
async function fzapInbound(admin: SupabaseClient, input: InboundWebhookInput): Promise<InboundWebhookOutcome> {
  if (!verifyInboundWebhookSignature(input.session.provider, input.rawBody, input.headers, input.secret)) {
    return { ok: false, code: "unauthorized", message: "bad_signature" };
  }
  const leitura = lerEntregaFzap(input.rawBody, input.headers);
  if (!leitura.ok) {
    return leitura.motivo === "json_invalido"
      ? { ok: false, code: "invalid_json", message: "invalid_json" }
      : { ok: false, code: "contrato_violado", message: `payload fora do contrato do canal: ${leitura.campos.join(", ")}` };
  }
  const r = await ingerirEnvelopeFzap(admin, {
    organizationId: input.session.organization_id,
    channelSessionId: input.session.id,
    envelope: leitura.envelope,
  });
  return { ok: true, body: { ...r } };
}
```
- Em `lib/channels/fzap/webhook.ts`, exporte `export const FZAP_ACEITA_TOKEN_DO_CORPO = false; // só true após a Task 12 medir que headers customizados não chegam` e use no `verifyFzapInbound` como default. A Task 12 atualiza o valor/data se a sonda exigir.

- [ ] **Step 5: Rodar os testes**

Run: `pnpm vitest run tests/unit/canal-fzap-inbound.test.ts tests/unit/channel-sms-inbound.test.ts tests/unit/canal-fzap-webhook.test.ts`
Expected: PASS; os testes SMS servem de controle de não regressão do caminho genérico.

- [ ] **Step 6: Commit**

```bash
git add lib/channels/fzap/inbound.ts lib/channels/fzap/webhook.ts lib/channels/inbound.ts tests/unit/canal-fzap-inbound.test.ts
git commit -m "feat(canais): entrada FZAP no seam de webhook"
```

---

### Task 7: Adapter FZAP — envio, reação, leitura, saúde e mídia recebida

**Files:**
- Modify: `lib/channels/adapters/fzap.ts` (completar o stub da Task 3)
- Test: `tests/unit/canal-fzap-adapter.test.ts`

**Interfaces:**
- `fzapAdapter` implementa `ChannelAdapter`;
- `send(envelope)`:
  - `resolveRecipient`: normaliza `phoneNumber` para dígitos DDI+DDD+número (sem `+`/símbolos; grupo → `null`);
  - `isConfigured(): true` (síncrono; credencial na sessão; `send` falha fechado);
  - `send`: resolve credenciais por `organizationId + sessionRef`; `beforeSend?.()` antes da chamada; escolhe endpoint:
    - `text` → `POST /chat/send/text` `{ phone, body }` (+ `id`? não enviar `id` inventado); exige corpo não vazio;
    - `image` → `POST /chat/send/image` `{ phone, image: media.url, caption?, mimeType?, fileName? }`;
    - `audio` → `POST /chat/send/audio` `{ phone, audio: media.url, ptt: true }` (ogg/opus; sem legenda para PTT);
    - `document` → `POST /chat/send/document` `{ phone, document: media.url, fileName?, mimeType?, caption? }`;
    - `video` → `POST /chat/send/video` `{ phone, video: media.url, caption? }`;
    - `contact`/`location`/`sticker`/`template` → lança `fzap_error: tipo_nao_suportado` (capability correspondente `false`);
  - extrai `data.id` como `externalId`; se ausente, lança `fzap_send_without_id`;
  - resposta 429 ou motivo `desacelerar` → lança `fzap_throttled: ...`; credencial/desconectado → `fzap_not_configured: ...` (mensagem fica `queued`); outros → `fzap_error: ...`; nunca incluir token/base URL em mensagem;
  - `sendReaction({ sessionRef, recipient, externalId, emoji })`: `POST /chat/react` `{ phone: recipientDigits, body: emoji || "remove", id: externalId }`; devolve `{ externalId: null }`;
  - `marcarLeitura`: implementar método opcional? O `ChannelAdapter` não tem `markRead` explícito no contrato lido — verificar antes de codar. Se não houver método no tipo, adicionar um método opcional `markRead?`? **Não alterar o contrato sem consumidor**: o envio já passa `readExternalIds` em `OutboundEnvelope`; o adapter pode chamar `/chat/markread` no fim do `send` quando `envelope.readExternalIds` estiver presente, usando `chat = "${recipientDigits}@s.whatsapp.net"` e `id: readExternalIds`. Coberto no teste de `send`.
  - `checkHealth`: chama `GET /session/status` via credenciais; mapeia:
    - `loggedIn: true` → `{ reachable: true, status: "WORKING", detail: null }`;
    - `connected: true, loggedIn: false` → `status: "STARTING"` (sem QR não é `SCAN_QR_CODE`; a tela de status ao vivo tem o mapa detalhado);
    - `connected: false` → `status: "STOPPED"` (a menos que resposta traga `loggedIn: true`, aí `WORKING`);
    - credencial recusada (401/403/422) → `{ reachable: true, status: "FAILED", detail: null }`;
    - rede/5xx → `{ reachable: false, status: null, detail: ... }`;
    - sem credencial → `{ reachable: false, status: null, detail: "sem_credencial_para_a_sessao" }`.
  - `fetchInboundMedia({ organizationId, sessionRef, url, hintMime })`: para `fzap-media:<messageId>` chama `GET /chat/messages/${encodeURIComponent(messageId)}/media` com token da sessão; lê resposta por `lerMidiaComTeto`, valida `content-type`/`hintMime` e devolve `{ buffer, mime }`; para URL `https://` dos extras, baixa via guarda anti-SSRF (`assertDestinoResolvidoSeguro` + `fetchNoEnderecoConferido`) com teto e validação de tipo. `data:` não deve chegar aqui (persistência inline na ingestão). A forma exata da resposta do endpoint de mídia será congelada na Task 12 (binário vs JSON); o teste da Task 12 fixa a amostra.
  - `codes`: `notConfigured: "fzap_not_configured"`, `sendFailed: "fzap_error"`, `unknownError: "fzap_unknown"`, `throttled: "fzap_throttled"`.

- [ ] **Step 1: Escrever o teste falho**

`tests/unit/canal-fzap-adapter.test.ts` (mocka credenciais e `fetch`):

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/automation/outbound-ip", () => ({
  assertDestinoResolvidoSeguro: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("@/lib/automation/outbound-fetch", () => ({
  fetchNoEnderecoConferido: (u: string | URL, init: RequestInit) => fetch(u, init),
}));
const creds = vi.fn();
vi.mock("@/lib/channels/fzap/credentials", () => ({
  credenciaisDaInstanciaFzap: (...a: unknown[]) => creds(...a),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

import { getAdapter } from "@/lib/channels";

const ENVELOPE = {
  organizationId: "org-1",
  sessionRef: "inst-1",
  to: "5511999998888",
  kind: "text" as const,
  body: "Olá",
};

function responder(status: number, corpo: unknown, headers: Record<string, string> = {}) {
  const f = vi.fn(async () => new Response(JSON.stringify(corpo), { status, headers }));
  vi.stubGlobal("fetch", f);
  return f;
}

beforeEach(() => {
  creds.mockReset();
  creds.mockResolvedValue({
    channelSessionId: "s1",
    baseUrl: "https://fzap.exemplo.com",
    token: "tok-instancia-segredo",
    instanceId: "inst-1",
    webhookSecret: "wsegredo",
    webhookId: "wh1",
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("adapter FZAP", () => {
  const adapter = getAdapter("fzap");

  it("endereça telefone normalizado e recusa grupo", () => {
    expect(adapter.resolveRecipient({ isGroup: false, groupChatId: null, phoneNumber: "+55 (11) 99999-8888", waIdentity: null })).toBe("5511999998888");
    expect(adapter.resolveRecipient({ isGroup: true, groupChatId: "1@g.us", phoneNumber: "+5511999998888", waIdentity: null })).toBeNull();
    expect(adapter.resolveRecipient({ isGroup: false, groupChatId: null, phoneNumber: null, waIdentity: null })).toBeNull();
  });

  it("envia texto pelo endpoint nativo com header token e devolve data.id", async () => {
    const f = responder(200, { success: true, code: 200, data: { id: "ABC123", timestamp: 1735000000 } });
    const r = await adapter.send(ENVELOPE);
    expect(r).toEqual({ externalId: "ABC123" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://fzap.exemplo.com/chat/send/text");
    expect((init.headers as Record<string, string>).token).toBe("tok-instancia-segredo");
    expect(JSON.parse(String(init.body))).toEqual({ phone: "5511999998888", body: "Olá" });
  });

  it("chama beforeSend antes de sair e escolhe endpoint/campos de imagem, áudio PTT, documento e vídeo", async () => {
    const ordem: string[] = [];
    responder(200, { success: true, data: { id: "M1" } });
    await adapter.send({ ...ENVELOPE, beforeSend: async () => void ordem.push("antes") });
    expect(ordem).toEqual(["antes"]);

    const casos: Array<[Record<string, unknown>, string]> = [
      [{ kind: "image", media: { url: "https://x/a.jpg", mime: "image/jpeg", filename: "a.jpg", caption: "foto" } }, "/chat/send/image"],
      [{ kind: "audio", media: { url: "https://x/a.ogg", mime: "audio/ogg" } }, "/chat/send/audio"],
      [{ kind: "document", media: { url: "https://x/a.pdf", mime: "application/pdf", filename: "a.pdf", caption: "doc" } }, "/chat/send/document"],
      [{ kind: "video", media: { url: "https://x/a.mp4", mime: "video/mp4", caption: "cli" } }, "/chat/send/video"],
    ];
    for (const [extra, path] of casos) {
      const f = responder(200, { success: true, data: { id: "M2" } });
      await adapter.send({ ...ENVELOPE, ...extra } as never);
      expect((f.mock.calls[0] as unknown as [string])[0]).toContain(path);
    }
  });

  it("mapeia 429 → throttled, 401/409 → notConfigured e 422 → sendFailed, sem vazar token", async () => {
    responder(429, { success: false, error: "rate" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_throttled:/);
    responder(401, { success: false, error: "no" });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    responder(422, { success: false, error: "bad phone" });
    const err = await adapter.send(ENVELOPE).then(() => new Error("x"), (e: Error) => e);
    expect(err.message).toMatch(/^fzap_error:/);
    expect(err.message).not.toContain("tok-instancia-segredo");
  });

  it("sem credencial responde notConfigured sem chamar a rede", async () => {
    creds.mockResolvedValue(null);
    const f = responder(200, { success: true, data: { id: "x" } });
    await expect(adapter.send(ENVELOPE)).rejects.toThrow(/^fzap_not_configured:/);
    expect(f).not.toHaveBeenCalled();
  });

  it("reação e markread usam /chat/react e /chat/markread com os ids do envelope", async () => {
    const f = responder(200, { success: true, data: null });
    await adapter.sendReaction!({ organizationId: "org-1", sessionRef: "inst-1", recipient: "5511999998888", externalId: "MSG1", emoji: "👍" });
    let [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/chat/react");
    expect(JSON.parse(String(init.body))).toMatchObject({ phone: "5511999998888", id: "MSG1", body: "👍" });

    responder(200, { success: true, data: { id: "MSG2" } });
    const f2 = vi.fn(async (u: string, i?: RequestInit) => {
      if (String(u).includes("/chat/markread")) return new Response(JSON.stringify({ success: true, data: null }), { status: 200 });
      return new Response(JSON.stringify({ success: true, data: { id: "MSG2" } }), { status: 200 });
    });
    vi.stubGlobal("fetch", f2);
    await adapter.send({ ...ENVELOPE, readExternalIds: ["ENTRADA1", "ENTRADA2"] } as never);
    const call = f2.mock.calls.find(([u]) => String(u).includes("/chat/markread")) as unknown as [string, RequestInit];
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call[1].body))).toMatchObject({ id: ["ENTRADA1", "ENTRADA2"], chat: "5511999998888@s.whatsapp.net" });
  });

  it("saúde: loggedIn true → WORKING; connected sem loggedIn → STARTING; desconectado → STOPPED; 401 → FAILED; rede → inalcançável", async () => {
    const status = (data: Record<string, unknown>, st = 200) => responder(st, { success: true, data });
    status({ connected: true, loggedIn: true });
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toEqual({ reachable: true, status: "WORKING", detail: null });
    status({ connected: true, loggedIn: false });
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).status).toBe("STARTING");
    status({ connected: false, loggedIn: false });
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).status).toBe("STOPPED");
    status({}, 401);
    expect((await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).status).toBe("FAILED");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toMatchObject({ reachable: false, status: null });
    creds.mockResolvedValue(null);
    expect(await adapter.checkHealth!({ organizationId: "org-1", sessionRef: "inst-1" })).toEqual({
      reachable: false,
      status: null,
      detail: "sem_credencial_para_a_sessao",
    });
  });

  it("mídia recebida: referência fzap-media:<id> baixa por /chat/messages/<id>/media com token e teto", async () => {
    const f = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", f);
    const r = await adapter.fetchInboundMedia!({
      organizationId: "org-1",
      sessionRef: "inst-1",
      url: "fzap-media:ABC123",
      hintMime: "image/jpeg",
    });
    expect(r.mime).toBe("image/jpeg");
    expect(r.buffer.length).toBe(3);
    expect((f.mock.calls[0] as unknown as [string])[0]).toContain("/chat/messages/ABC123/media");
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-adapter.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar o adapter completo**

Substitua o stub mantendo `provider: "fzap"` e `codes`. Use `credenciaisDaInstanciaFzap(createAdminClient(), ...)` e `fzapRequest` com `auth: { kind: "instance", token }`. O `fzapRequest` usa o caminho real (`assertDestinoResolvidoSeguro` + `fetchNoEnderecoConferido`) quando `fetchImpl` não é passado; o teste acima já dubla esses dois módulos para redirecionar ao `fetch` global, preservando a guarda anti-SSRF no app. Idem para `fetchInboundMedia`/download de URL.

Regras de implementação do adapter:
- `phoneDigits`: use `toE164Digits(input.phoneNumber)` de `./meta-cloud`; `resolveRecipient` devolve os dígitos ou `null`.
- `enviar`: corpo por tipo; use `envelope.media?.url` em `image/audio/document/video`; `audio` manda `ptt: true`; `document` `fileName`/`mimeType`/`caption`; `video` `caption`; `image` `caption`/`mimeType`/`fileName`; recuse `sticker`/`location`/`contact`/`template` com `fzap_error: tipo_nao_suportado`.
- `markread`: siga o padrão do adapter WAHA (`lib/channels/adapters/waha.ts:583-589`): depois do envio bem-sucedido, se `envelope.readExternalIds?.length`, dispare `void marcarLidas(...)` em melhor esforço para `POST /chat/markread` com `{ id: readExternalIds, chat: \`${digits}@s.whatsapp.net\` }`; falha da leitura não desfaz o envio. O envio em si lê a credencial uma vez e reutiliza.
- `sendReaction` usa `POST /chat/react`; `emoji` vazio vira `body: "remove"`. `fetchInboundMedia` e `checkHealth` seguem os contratos da seção Interfaces.

- [ ] **Step 4: Rodar o teste do adapter e o de capability**

Run: `pnpm vitest run tests/unit/canal-fzap-adapter.test.ts tests/unit/channel-capability-matrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/channels/adapters/fzap.ts tests/unit/canal-fzap-adapter.test.ts
git commit -m "feat(canais): adapter FZAP de envio, reação, leitura, saúde e mídia"
```

---

### Task 8: Ciclo de vida da conexão FZAP (gerenciado, manual, QR, webhook, desconexão)

**Files:**
- Create: `lib/channels/fzap/connect.ts`
- Modify: `lib/channels/whatsapp-qr/index.ts` (barrel neutro)
- Test: `tests/unit/canal-fzap-connect.test.ts`

**Interfaces neutras exportadas pelo barrel `lib/channels/whatsapp-qr/index.ts`:**
```ts
export const ROTULO_DO_CANAL = "FZAP";
export const PROVEDOR_DO_CANAL_WHATSAPP_QR = "fzap";
export {
  conectarFzapManual,
  conectarFzapGerenciado,
  desconectarFzap,
  estadoDasConexoesFzap,
  limparWebhookFzapDaConexao,
  listarConexoesFzap,
  modoGerenciadoFzap,
  mapearStatusFzap,
  reconectarFzap,
  statusVivoFzap,
  type ConexaoFzapNaTela,
  type ResultadoConexaoFzap,
} from "../fzap/connect";
```
(Nenhum nome de provedor aparece fora de `lib/channels/`; o barrel tem caminho neutro e é o único importado por rota/tela/rota de exclusão.)

**Funções:** `mapearStatusFzap` (pura), `listarConexoesFzap`, `estadoDasConexoesFzap`, `conectarFzapManual`, `conectarFzapGerenciado`, `reconectarFzap`, `statusVivoFzap`, `desconectarFzap`, `limparWebhookFzapDaConexao`.

- [ ] **Step 1: Escrever o teste falho**

`tests/unit/canal-fzap-connect.test.ts` (mockar `fetch` via os dois mocks de guarda da Task 7, `createAdminClient`, `encryptWebhookSecret`, `decryptWebhookSecret`, `reactivateChannelSession`; usar um fake de query que registra os chamados de `.from("channel_sessions")` e devolve linhas):

```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/automation/outbound-ip", () => ({ assertDestinoResolvidoSeguro: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("@/lib/automation/outbound-fetch", () => ({ fetchNoEnderecoConferido: (u: string | URL, init: RequestInit) => fetch(u, init) }));
const encrypt = vi.fn(async (_db: unknown, valor: string) => `enc:${valor}`);
const decrypt = vi.fn(async (_db: unknown, valor: string) => valor.replace(/^enc:/, ""));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: (...a: unknown[]) => encrypt(...(a as [unknown, string])),
  decryptWebhookSecret: (...a: unknown[]) => decrypt(...(a as [unknown, string])),
}));

import { limparWebhookFzapDaConexao, mapearStatusFzap } from "@/lib/channels/whatsapp-qr";

afterEach(() => vi.unstubAllGlobals());

describe("mapa de status FZAP", () => {
  it("só loggedIn true é WORKING; connected sem loggedIn é STARTING ou SCAN_QR_CODE", () => {
    expect(mapearStatusFzap({ connected: true, loggedIn: true, qrCode: null })).toEqual({ status: "WORKING", qrCode: null });
    expect(mapearStatusFzap({ connected: true, loggedIn: false, qrCode: "data:image/png;base64,QR" })).toEqual({
      status: "SCAN_QR_CODE",
      qrCode: "data:image/png;base64,QR",
    });
    expect(mapearStatusFzap({ connected: true, loggedIn: false, qrCode: null })).toEqual({ status: "STARTING", qrCode: null });
    expect(mapearStatusFzap({ connected: false, loggedIn: false, qrCode: null })).toEqual({ status: "STOPPED", qrCode: null });
  });
});

describe("desconexão FZAP", () => {
  it("remove SÓ o webhook criado e nunca chama logout/reset/exclusão de instância", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ success: true, data: null }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    const chamadasDelete: string[] = [];
    const admin = fakeAdmin({
      sessao: {
        id: "s1",
        organization_id: "org-1",
        provider: "fzap",
        fzap_instance_id: "inst-1",
        fzap_base_url: "https://fzap.exemplo.com",
        fzap_token_encrypted: "enc:tok",
        fzap_webhook_id: "wh-1",
        webhook_secret_encrypted: "enc:seg",
      },
      aoDeletar: (u: string) => chamadasDelete.push(u),
    });
    const r = await limparWebhookFzapDaConexao(admin.db, { organizationId: "org-1", channelSessionId: "s1" });
    expect(r).toBe("removido");
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://fzap.exemplo.com/webhook/wh-1");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>).token).toBe("tok");
    expect(chamadasDelete.join(" ")).not.toMatch(/logout|reset|admin\/users/);
  });

  it("sem webhook id não chama a rede e responde nada_a_remover", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", f);
    const admin = fakeAdmin({
      sessao: {
        id: "s1",
        organization_id: "org-1",
        provider: "fzap",
        fzap_instance_id: null,
        fzap_base_url: "https://fzap.exemplo.com",
        fzap_token_encrypted: "enc:tok",
        fzap_webhook_id: null,
        webhook_secret_encrypted: "enc:seg",
      },
    });
    expect(await limparWebhookFzapDaConexao(admin.db, { organizationId: "org-1", channelSessionId: "s1" })).toBe(
      "nada_a_remover",
    );
    expect(f).not.toHaveBeenCalled();
  });
});
```

O helper `fakeAdmin` do teste deve implementar a cadeia de `from`, `select`, `eq`, `is`, `maybeSingle`, `update`, `insert` e registrar inserts/updates; os testes de conexão manual/gerenciada verificam:
- manual: `GET /session/status` com `token`, sem gravar em caso de 401/422; `POST /webhook` com `url` contendo `/api/v1/webhooks/channel/`, `events` e `headers["x-fzap-secret"]`; token e segredo são cifrados via `encryptWebhookSecret`; a resposta não contém token; modo manual **não** usa `FZAP_ADMIN_TOKEN` nem `Authorization` em `/admin/users`;
- gerenciado: só com as duas envs; `POST /admin/users` com `Authorization` admin e `{name, token}`; `POST /session/connect {immediate:true}` com header `token` da instância; falha no webhook compensa com `DELETE /webhook/{id}` e nunca `DELETE /admin/users`;
- reconectar: chama `/session/connect {immediate:true}` e não faz logout/reset;
- status vivo: devolve apenas `connected/logged_in/qr_code/jid/status/display_name/phone_number`, sem token/base URL.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run tests/unit/canal-fzap-connect.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `connect.ts`**

Regras obrigatórias de implementação:
- `EVENTOS = ["Message", "Receipt", "ReadReceipt", "Connected", "Disconnected", "MediaRetry"]`; `POST /webhook` body `{ url, label: "DeskcommCRM", events: EVENTOS, headers: { "x-fzap-secret": segredoWebhook } }`. **Não** envie `active` (não está no OpenAPI; só após Task 12 se medido).
- `urlDoWebhook(base, pathToken) = \`${base.replace(/\/+$/, "")}/api/v1/webhooks/channel/${pathToken}\``.
- `registrarWebhook(baseUrl, token, url, segredo, webhookIdExistente?)`: se `webhookIdExistente`, `PUT /webhook/${id}` com o mesmo body; se resposta `not found`/404, cai para `POST /webhook`; caso contrário `POST /webhook`; devolve `data.id` (string) ou erro tipado.
- `removerWebhook(baseUrl, token, id)`: `DELETE /webhook/${id}`; 404 é sucesso idempotente.
- `conectarFzapManual`: `normalizarBaseUrl`; token `.trim().length >= 8`; chama `GET /session/status` com token; lê `data.jid` local se string; `instanceId = typeof data.instanceId === "string" ? data.instanceId : null`; gera segredo (`randomBytes(32).toString("hex")`) e path token (`randomBytes(24).toString("hex")`); registra webhook; cifra token e segredo; procura sessão existente da org com `provider='fzap'` e `archived_at is null` cujo `(fzap_instance_id, fzap_base_url)` bata com a nova (ou `fzap_base_url` igual quando `instanceId` nulo); atualiza essa linha (se existente) ou insere; em conflito `23505` devolve `{ok:false, status:409, code:"conflict", message:"Já existe uma conexão ativa para esta instância."}`; devolve `{ok:true, channelSessionId, displayName, webhookUrl, instanceId}`. Nunca devolve token/segredo.
- `conectarFzapGerenciado`: exige `modoGerenciadoFzap()` senão `{ok:false, status:422, code:"invalid_request", message:"O modo gerenciado não está habilitado nesta instalação."}`; gera token de instância forte (`randomBytes(32).toString("hex")`), chama `POST /admin/users` com `auth:{kind:"admin",token:adminToken}`, body `{ name: "DeskcommCRM", token: tokenInstancia }`; lê `data.id` (senão erro contrato); chama `POST /session/connect` com `{immediate:true}` e auth da instância; registra webhook; cifra; salva sessão; qualquer falha após criar webhook tenta `DELETE /webhook/{id}` sem lançar e devolve `fail` tipado; **nunca** chama `DELETE /admin/users`; também nunca cai para token admin nas chamadas de instância.
- `salvarSessao`: se existente arquivada, use `reactivateChannelSession` (mesmo padrão do bot) e devolva id; se existente ativa, `update` na linha (sem mexer em `provider`/`organization_id`); se nova, `insert` com `metadata: metadataInicialDoCanal()`; grava `phone_number` como `+dígitos` quando jid existe; `display_name` informado ou `WhatsApp ${phone ?? instanceId ?? "conectado"}` (não use marca de outro provedor); `status: "STARTING"` (conectar manual não confirma login; status vivo decide).
- `estadoDasConexoesFzap(admin, orgId)`: lista conexões ativas com `id/display_name/phone_number/status/fzap_instance_id/fzap_webhook_id/webhook_path_token/created_at`; não decifra nem devolve token/base URL; devolve `{label: ROTULO_DO_CANAL, modes:{managed:Boolean(modoGerenciadoFzap()), manual:true}, connections: ConexaoFzapNaTela[]}` com `webhook_url` montada se houver path token.
- `reconectarFzap(admin, {organizationId, channelSessionId})`: carrega credenciais por sessão id (nova função interna `credenciaisPorSessaoId` que filtra org+provider+id e decifra); chama `POST /session/connect` `{immediate:true}`; erro "already" (status 409 ou mensagem `already connected`/`already logged in` conforme doc) é sucesso; atualiza status para `STARTING` quando ok; nunca logout/reset.
- `statusVivoFzap(admin, {organizationId, channelSessionId})`: carrega credenciais; `GET /session/status`; `mapearStatusFzap`; `jid` string; atualiza `channel_sessions.status` para o mapeado se mudou (sem marcar WORKING sem `loggedIn`); devolve `{session_id, display_name, phone_number, connected, logged_in, qr_code, jid, status}` (sem token/base URL). Se credencial recusada, devolve `status: "FAILED"` com `connected:false, logged_in:false`; se inalcançável, `reachable:false` e mantém status? Spec: sonda inalcançável não inventa queda; aqui devolve `reachable:false` e não altera o status do banco.
- `desconectarFzap(admin, {organizationId, channelSessionId, userId, requestId})`: carrega sessão; se `fzap_webhook_id`, chama `DELETE /webhook/{id}` (best-effort; registra resultado); arquiva a linha (`archived_at: now`, `status: "STOPPED"`, `status_reason: "desconectado_pelo_crm"`), rotaciona `webhook_path_token` para `randomBytes(24).toString("hex")`, substitui `fzap_token_encrypted` e `webhook_secret_encrypted` por `encryptWebhookSecret(admin, randomBytes(32).toString("hex"))`, zera `fzap_webhook_id`; **nunca** `/session/logout`, `/session/reset`; devolve `{ok:true, webhook: "removido"|"sem_webhook"|"falhou"}`; auditar na rota.
- `limparWebhookFzapDaConexao(admin, {organizationId, channelSessionId})`: carrega linha fzap (ativa ou não) por org+id+provider; se `fzap_webhook_id` nulo → `"nada_a_remover"`; senão decifra token (via `credenciaisDaInstanciaFzap` usando `fzap_instance_id ?? fzap_base_url`) e chama `DELETE /webhook/{id}`; 404/2xx → `"removido"`; falha de rede/credencial → `"falhou"`; **nunca** deloga/ação destrutiva na instância.
- `mapearStatusFzap` puro com o mapa exato testado.

- [ ] **Step 4: Rodar os testes**

Run: `pnpm vitest run tests/unit/canal-fzap-connect.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/channels/fzap/connect.ts lib/channels/whatsapp-qr/index.ts tests/unit/canal-fzap-connect.test.ts
git commit -m "feat(canais): ciclo de vida da conexão FZAP"
```

---

### Task 9: Rotas neutras de conexão e status

**Files:**
- Create: `app/api/v1/channels/whatsapp-qr/route.ts`
- Create: `app/api/v1/channels/whatsapp-qr/status/route.ts`
- Test: `app/api/v1/channels/whatsapp-qr/route.test.ts`
- Test: `app/api/v1/channels/whatsapp-qr/status/route.test.ts`

**Interfaces:**
- `GET /api/v1/channels/whatsapp-qr` → `{ data: { label, modes: { managed, manual }, connections: [] } }`
- `POST` body Zod discriminated union:
  `{acao:"conectar_gerenciado", display_name?}` | `{acao:"conectar_manual", base_url, token, display_name?}` | `{acao:"reconectar", session_id}` | `{acao:"desconectar", session_id}`.
  Respostas: 200 com `{data:{...}}`, 404 sessão inexistente, 409 conflito de instância ativa, 422 entrada/modo inválido, 502 falha do FZAP (mapear motivo), 401/403 pelos guards. Sempre sem token.
- `GET /api/v1/channels/whatsapp-qr/status?session_id=<uuid>` → `{ data: { session_id, display_name, phone_number, connected, logged_in, qr_code, jid, status, reachable } }`.

**Fluxo obrigatório do POST:**
1. `requireSupportWrite()` primeiro (retorna resposta se negado);
2. `requireRole("admin", { requestId, resource: "channels_whatsapp_qr" })`;
3. `const orgId = authz.org.orgId;` nunca do corpo;
4. `Zod.safeParse(await req.json().catch(() => null))`; todo input validado;
5. org da sessão passada ao módulo; `basePublicaDaInstalacao(req)` para a URL do webhook;
6. `fail()`/`ok()` e `audit()` conforme ação:
   - `conectar_gerenciado`/`conectar_manual`: `action: "channel.connected"`, `metadata: { canal: "whatsapp_qr", modo, instance_id?, base_url_host }` (nunca token/segredo);
   - `reconectar`: `action: "channel.reconnected"`, `resourceType:"channel_session"`, `resourceId: session_id`;
   - `desconectar`: `action: "channel.archived"` (ou `"channel.deleted"`? a linha é arquivada; use `channel.archived` com metadata `{canal:"whatsapp_qr", webhook}`).
7. `audit` fire-and-forget `void audit(...)`.

- [ ] **Step 1: Escrever os testes falhos**

`app/api/v1/channels/whatsapp-qr/route.test.ts` (seguindo `app/api/v1/channels/bot/route.test.ts`): mockar `requireRole`, `requireSupportWrite`, `createAdminClient`, `audit`, `basePublicaDaInstalacao`, e o barrel `@/lib/channels/whatsapp-qr` com funções espiãs. Casos:
- `GET` devolve `label`, `modes` e conexões sem token/base URL;
- `POST conectar_manual` com URL/token chama `conectarFzapManual` com `organizationId` da sessão e `webhookUrlBase`, e a resposta 200 não contém o token;
- `POST` com `requireSupportWrite` negado devolve a resposta do guard e **não** chama o módulo;
- `POST` com corpo inválido (base_url `ftp://`, token curto, session_id não uuid) → 422;
- `POST desconectar` chama `desconectarFzap` com org da sessão e audita;
- conflito do módulo (`{ok:false, status:409}`) vira `fail("conflict", ..., 409)`;
- nenhuma chamada com `organization_id` vindo do corpo (envie `organization_id` extra no body e verifique que a chamada usa `authz.org.orgId`).

`app/api/v1/channels/whatsapp-qr/status/route.test.ts`: `GET` sem `session_id`/uuid inválido → 422; `GET` válido chama `statusVivoFzap` e devolve apenas os campos normalizados; resposta não inclui `token`, `base_url` nem `fzap_token_encrypted`; guard de suporte/RBAC.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run app/api/v1/channels/whatsapp-qr/route.test.ts app/api/v1/channels/whatsapp-qr/status/route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar as rotas**

`route.ts`:
```ts
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  conectarFzapGerenciado,
  conectarFzapManual,
  desconectarFzap,
  estadoDasConexoesFzap,
  reconectarFzap,
} from "@/lib/channels/whatsapp-qr";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { basePublicaDaInstalacao } from "@/lib/webhooks/url-publica";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const corpoSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("conectar_gerenciado"), display_name: z.string().trim().max(80).optional() }),
  z.object({
    acao: z.literal("conectar_manual"),
    base_url: z.string().trim().url().max(500),
    token: z.string().trim().min(8).max(500),
    display_name: z.string().trim().max(80).optional(),
  }),
  z.object({ acao: z.literal("reconectar"), session_id: z.string().uuid() }),
  z.object({ acao: z.literal("desconectar"), session_id: z.string().uuid() }),
]);

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;
  const estado = await estadoDasConexoesFzap(createAdminClient(), authz.org.orgId);
  return ok(estado, { requestId });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;

  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("invalid_request", "Confira os dados da conexão e tente de novo.", 422, { requestId });
  }
  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const acao = parsed.data;

  if (acao.acao === "conectar_gerenciado" || acao.acao === "conectar_manual") {
    const r =
      acao.acao === "conectar_gerenciado"
        ? await conectarFzapGerenciado(admin, {
            organizationId: orgId,
            webhookUrlBase: basePublicaDaInstalacao(req),
            displayName: acao.display_name,
            userId: authz.user.id,
            requestId,
          })
        : await conectarFzapManual(admin, {
            organizationId: orgId,
            baseUrl: acao.base_url,
            token: acao.token,
            webhookUrlBase: basePublicaDaInstalacao(req),
            displayName: acao.display_name,
            userId: authz.user.id,
            requestId,
          });
    if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
    void audit({
      action: "channel.connected",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: r.channelSessionId,
      requestId,
      metadata: {
        canal: "whatsapp_qr",
        modo: acao.acao === "conectar_gerenciado" ? "gerenciado" : "manual",
        ...(r.instanceId ? { instance_id: r.instanceId } : {}),
      },
    });
    return ok(
      {
        connected: true,
        channel_session_id: r.channelSessionId,
        display_name: r.displayName,
        webhook_url: r.webhookUrl,
        status: "STARTING",
      },
      { requestId },
    );
  }

  if (acao.acao === "reconectar") {
    const r = await reconectarFzap(admin, { organizationId: orgId, channelSessionId: acao.session_id });
    if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
    void audit({
      action: "channel.reconnected",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "channel_session",
      resourceId: acao.session_id,
      requestId,
      metadata: { canal: "whatsapp_qr" },
    });
    return ok({ reconnected: true, session_id: acao.session_id, status: r.status }, { requestId });
  }

  const r = await desconectarFzap(admin, {
    organizationId: orgId,
    channelSessionId: acao.session_id,
    userId: authz.user.id,
    requestId,
  });
  if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
  void audit({
    action: "channel.archived",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "channel_session",
    resourceId: acao.session_id,
    requestId,
    metadata: { canal: "whatsapp_qr", webhook: r.webhook },
  });
  return ok({ disconnected: true, webhook: r.webhook }, { requestId });
}
```

`status/route.ts`:
```ts
import { randomUUID } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { statusVivoFzap } from "@/lib/channels/whatsapp-qr";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const querySchema = z.object({ session_id: z.string().uuid() });

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "channels_whatsapp_qr" });
  if (!authz.ok) return authz.response;
  const parsed = querySchema.safeParse({ session_id: req.nextUrl.searchParams.get("session_id") });
  if (!parsed.success) return fail("invalid_request", "Informe a conexão.", 422, { requestId });
  const r = await statusVivoFzap(createAdminClient(), {
    organizationId: authz.org.orgId,
    channelSessionId: parsed.data.session_id,
  });
  if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
  return ok(r.estado, { requestId });
}
```

A rota status vive em `app/api/v1/channels/whatsapp-qr/status/route.ts`; o módulo `statusVivoFzap` devolve `{ ok: true; estado: {...} } | { ok:false; code; message; status }`.

- [ ] **Step 4: Rodar os testes das rotas**

Run: `pnpm vitest run app/api/v1/channels/whatsapp-qr/route.test.ts app/api/v1/channels/whatsapp-qr/status/route.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/api/v1/channels/whatsapp-qr/route.ts app/api/v1/channels/whatsapp-qr/status/route.ts app/api/v1/channels/whatsapp-qr/route.test.ts app/api/v1/channels/whatsapp-qr/status/route.test.ts
git commit -m "feat(canais): rotas neutras de conexão e status por QR"
```

---

### Task 10: Aba em Conexões, tela neutra e i18n

**Files:**
- Create: `components/connections/CanalWhatsappQrClient.tsx`
- Modify: `components/connections/ConexoesShell.tsx`
- Modify: `app/app/connections/page.tsx`
- Modify: `lib/i18n/dicionario.ts`
- Modify: `lib/i18n/traducoes/en.json`
- Modify: `lib/i18n/traducoes/pt-PT.json`
- Test: `components/connections/CanalWhatsappQrClient.test.tsx`
- Test: `tests/unit/canal-fzap-conexoes-aba.test.tsx` (shell/render)

**Interfaces:**
- `ConexoesShell` ganha prop opcional `whatsappQr?: { label: string } | null`; quando presente, mostra `TabsTrigger value="whatsapp-qr"` com `whatsappQr.label` e `TabsContent` com `<CanalWhatsappQrClient />`; `?aba=whatsapp-qr` só aceita quando a prop existe (mesmo padrão de `sms`/`bot`/`chat`).
- `app/app/connections/page.tsx` importa `ROTULO_DO_CANAL` do barrel neutro `@/lib/channels/whatsapp-qr` e passa `whatsappQr={{ label: ROTULO_DO_CANAL }}`.
- `CanalWhatsappQrClient`:
  - `GET /api/v1/channels/whatsapp-qr` com React Query;
  - cartão gerenciado apenas se `modes.managed`, botão `t("Criar instância e conectar")` → POST `{ acao:"conectar_gerenciado" }`;
  - formulário manual com `Label`/`Input` (`URL do servidor`, `Token da instância`, `type="password"`, `autoComplete="off"`), botão `t("Conectar")`, limpa o campo token após sucesso, copy explica que o token fica cifrado e não é mostrado de novo;
  - lista de conexões mostrando `display_name`, `phone_number`, badge de estado via `lerEstadoDoCanal(status)`, botões `Reconectar` e `Desconectar`; `Desconectar` abre `AlertDialog`/`Dialog` de confirmação que nomeia o alvo (display_name/telefone) e avisa que só o recebimento no CRM é removido, a instância no servidor não é deslogada; confirma chamando POST `{acao:"desconectar", session_id}`;
  - pareamento: quando status da conexão é `STARTING`/`SCAN_QR_CODE` (ou após reconectar), consulta `GET /api/v1/channels/whatsapp-qr/status?session_id=...` com `refetchInterval: 2000`; enquanto `status === "SCAN_QR_CODE" && qr_code`, mostra diálogo com `<img alt={t("QR para conectar o WhatsApp")} src={qr_code} />` e instrução de escanear no celular; ao chegar `WORKING`, para o polling e fecha o QR; ao desmontar/trocar de aba o React Query para; botão para pedir novo QR/chamar `Reconectar` se expirou;
  - erros via `toast.error(t(mensagem))`; nunca renderiza token nem mostra `base_url`/segredos na listagem (só usa no formulário manual recém-digitado).
- i18n: todas as strings visíveis passam por `t()`; adicione cada chave PT em `lib/i18n/dicionario.ts` com `{ es: "..." }`, e as mesmas chaves em `lib/i18n/traducoes/en.json` e `lib/i18n/traducoes/pt-PT.json` (as chaves são o texto PT exato). Não use nome de provider na copy: a marca vem de `label` do servidor; fale "servidor de WhatsApp", "instância". Exemplo de chaves:
  - `"Conexões de WhatsApp por servidor"`;
  - `"URL do servidor"`;
  - `"Token da instância"`;
  - `"O token fica guardado cifrado. Depois de gravar ele não é mostrado de novo."`;
  - `"Criar instância e conectar"`;
  - `"Reconectar"`, `"Desconectar"`, `"Desconectado"` (se já existirem, reuse);
  - `"Escanear o QR no celular em WhatsApp → Aparelhos conectados → Conectar um aparelho."`;
  - `"QR para conectar o WhatsApp"`;
  - `"Desconectar remove só o recebimento deste número no CRM. A instância no servidor continua conectada — ela não é deslogada nem apagada."`;
  - `"Nenhuma conexão ainda."`;
  - `"Conectado"`, `"Aguardando leitura do QR"`, `"Conectando…"`.
  Confira com o gate: `pnpm vitest run tests/unit/i18n-espanhol-cobre-a-tela.test.ts`.

- [ ] **Step 1: Escrever o teste falho do componente**

`components/connections/CanalWhatsappQrClient.test.tsx` (padrão de `CanalBotClient.test.tsx`):

```tsx
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { CanalWhatsappQrClient } from "./CanalWhatsappQrClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const estadoBase = {
  label: "FZAP",
  modes: { managed: false, manual: true },
  connections: [] as Array<Record<string, unknown>>,
};

function mount() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CanalWhatsappQrClient />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("formulário manual envia URL e token, limpa o token e não exibe segredo na lista", async () => {
  h.get.mockResolvedValue({ data: estadoBase });
  h.post.mockResolvedValue({ data: { connected: true, channel_session_id: "s1" } });
  mount();
  await screen.findByText("Token da instância");
  fireEvent.change(screen.getByLabelText("URL do servidor"), { target: { value: "https://fzap.exemplo.com" } });
  const token = screen.getByLabelText("Token da instância") as HTMLInputElement;
  fireEvent.change(token, { target: { value: "token-segredo-1234" } });
  fireEvent.click(screen.getByRole("button", { name: "Conectar" }));
  await waitFor(() =>
    expect(h.post).toHaveBeenCalledWith("/api/v1/channels/whatsapp-qr", {
      acao: "conectar_manual",
      base_url: "https://fzap.exemplo.com",
      token: "token-segredo-1234",
    }),
  );
  await waitFor(() => expect(token.value).toBe(""));
});

it("modo gerenciado só aparece quando o servidor informa que está disponível", async () => {
  h.get.mockResolvedValue({ data: { ...estadoBase, modes: { managed: false, manual: true } } });
  mount();
  await screen.findByText("Token da instância");
  expect(screen.queryByRole("button", { name: "Criar instância e conectar" })).toBeNull();
  cleanup();
  h.get.mockResolvedValue({ data: { ...estadoBase, modes: { managed: true, manual: true } } });
  mount();
  expect(await screen.findByRole("button", { name: "Criar instância e conectar" })).toBeTruthy();
});

it("conexão em pareamento mostra o QR e para de buscar quando o status vira WORKING", async () => {
  const conexao = { id: "s1", display_name: "Atendimento", phone_number: "+5511999998888", status: "SCAN_QR_CODE", webhook_url: "https://crm/api/v1/webhooks/channel/tok" };
  h.get.mockImplementation(async (url: string) => {
    if (url === "/api/v1/channels/whatsapp-qr") return { data: { ...estadoBase, connections: [conexao] } };
    if (url.includes("/status")) {
      return { data: { session_id: "s1", display_name: "Atendimento", phone_number: "+5511999998888", connected: true, logged_in: false, qr_code: "data:image/png;base64,AAA", jid: null, status: "SCAN_QR_CODE", reachable: true } };
    }
    throw new Error("url inesperada");
  });
  mount();
  const img = await screen.findByRole("img", { name: "QR para conectar o WhatsApp" });
  expect(img.getAttribute("src")).toContain("data:image/png");
  expect(screen.getByText(/Escanear o QR/)).toBeTruthy();
});
```

`tests/unit/canal-fzap-conexoes-aba.test.tsx`: monta `ConexoesShell` com `whatsappQr={{ label: "FZAP" }}` e mocks básicos de abas (ou verifica via render com `useSearchParams` mockado) e garante que a aba aparece com o rótulo do servidor e `?aba=whatsapp-qr` monta o componente.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run components/connections/CanalWhatsappQrClient.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar a aba, o componente e as traduções**

Siga o padrão de `CanalBotClient.tsx`/`CanalSmsClient.tsx`; para polling:
```tsx
const emPareamento = (status: string | null) => status === "STARTING" || status === "SCAN_QR_CODE";
const { data: statusVivo = null } = useQuery({
  queryKey: ["canal-whatsapp-qr-status", conexaoEmPareamento?.id],
  queryFn: async () =>
    (
      await apiClient.get<{ data: StatusVivo }>(
        `/api/v1/channels/whatsapp-qr/status?session_id=${encodeURIComponent(conexaoEmPareamento!.id)}`,
      )
    ).data,
  enabled: Boolean(conexaoEmPareamento?.id) && emPareamento(conexaoEmPareamento?.status ?? null),
  refetchInterval: (q) => {
    const s = (q.state.data as StatusVivo | undefined)?.status;
    return s === "WORKING" ? false : 2000;
  },
});
```
Renderize o QR quando `statusVivo?.qr_code` e `statusVivo.status === "SCAN_QR_CODE"`; use `Dialog`/`AlertDialog` do `components/ui`. Depois de `WORKING`, `qc.invalidateQueries({ queryKey: ["canal-whatsapp-qr"] })`.

Na tela, o botão "Desconectar" chama POST `{ acao: "desconectar", session_id }` só após confirmação; o de "Reconectar" chama `{ acao: "reconectar", session_id }` e invalida queries. A lista usa `nomeDoCanal` e `lerEstadoDoCanal` de `lib/channels/estado`.

Atualize `ConexoesShell` (prop, `aba` parsing, trigger, content) e `app/app/connections/page.tsx` (`whatsappQr={{ label: ROTULO_DO_CANAL }}`), sem escrever o nome do provedor na tela. O `label` vem do barrel neutro no servidor; o `t()` nunca traduz o rótulo do servidor (mostre `whatsappQr.label` direto, como `graphParceiro.label`/`bot.label`).

- [ ] **Step 4: Rodar testes, i18n e lint de canal**

Run: `pnpm vitest run components/connections/CanalWhatsappQrClient.test.tsx tests/unit/canal-fzap-conexoes-aba.test.tsx tests/unit/i18n-espanhol-cobre-a-tela.test.ts && pnpm lint:channels`
Expected: PASS; nenhum nome de provedor em `components/`/`app/`.

- [ ] **Step 5: Commit**

```bash
git add components/connections/CanalWhatsappQrClient.tsx components/connections/CanalWhatsappQrClient.test.tsx components/connections/ConexoesShell.tsx app/app/connections/page.tsx lib/i18n/dicionario.ts lib/i18n/traducoes/en.json lib/i18n/traducoes/pt-PT.json tests/unit/canal-fzap-conexoes-aba.test.tsx
git commit -m "feat(canais): aba e tela neutra de conexão por QR"
```

---

### Task 11: Limpeza do webhook na exclusão/arquivamento da conexão existente

**Files:**
- Modify: `app/api/v1/channel-sessions/[id]/route.ts`
- Test: `app/api/v1/channel-sessions/[id]/route.test.ts` (acrescentar caso FZAP) ou `tests/unit/canal-fzap-desconectar-rotina.test.ts` (novo, se o teste da rota for difícil de estender)

**Interfaces:**
- o DELETE/arquivamento existente, quando `session.provider === PROVEDOR_DO_CANAL_WHATSAPP_QR` (do barrel neutro), chama `limparWebhookFzapDaConexao(admin, {organizationId, channelSessionId})` antes do patch que arquiva/rotaciona `webhook_path_token`; registra o resultado no metadata/auditoria ou log sem segredo; nunca chama logout/reset/delete de instância.

- [ ] **Step 1: Escrever o teste falho**

No teste existente de `route.ts` (ou novo teste com os mocks de `requireRole`/`createClient`), criar uma sessão `provider: "fzap"`, mockar `limparWebhookFzapDaConexao` para devolver `"removido"` e verificar no DELETE que:
1. o cleanup foi chamado com `organizationId` e `channelSessionId` da sessão;
2. o patch final arquiva/rotaciona `webhook_path_token` (mesmo comportamento de SMS/bot);
3. nenhuma chamada HTTP foi feita a `/session/logout`, `/session/reset` ou `/admin/users`;
4. o resultado do cleanup não bloqueia o archive quando devolve `"falhou"` (best-effort), mas é logado.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run app/api/v1/channel-sessions/[id]/route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar o ramo**

Em `app/api/v1/channel-sessions/[id]/route.ts`:
```ts
import {
  limparWebhookFzapDaConexao,
  PROVEDOR_DO_CANAL_WHATSAPP_QR,
} from "@/lib/channels/whatsapp-qr";
```
No bloco que escolhe o ramo por provider (antes de `BOT_CHANNEL_PROVIDER` ou logo após `PROVEDOR_DO_CANAL_SMS`):
```ts
  } else if (session.provider === PROVEDOR_DO_CANAL_WHATSAPP_QR) {
    // O webhook que criamos no servidor de QR não fica órfão. Nunca deslogamos
    // nem apagamos a instância do operador: removemos só o nosso webhook.
    try {
      webhookQr = await limparWebhookFzapDaConexao(createAdminClient(), {
        organizationId: activeOrg.orgId,
        channelSessionId: id,
      });
      if (webhookQr === "falhou") {
        logger.warn("O servidor de QR recusou remover o webhook da conexão", {
          requestId,
          channel_session_id: id,
          organization_id: activeOrg.orgId,
        });
      }
    } catch (err) {
      webhookQr = "falhou";
      logger.warn("Falha ao remover o webhook da conexão de QR", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  }
```
Declare `let webhookQr: "removido" | "nada_a_remover" | "falhou" | "nao_qr" = "nao_qr";` junto das variáveis de resultado dos outros ramos, e inclua no `metadata` da auditoria do archive/deletion (`webhook_qr: webhookQr`). Não acrescente nome de provider em variável/rota; `webhookQr` é neutro.

- [ ] **Step 4: Rodar o teste e lint**

Run: `pnpm vitest run app/api/v1/channel-sessions/[id]/route.test.ts && pnpm lint:channels`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app/api/v1/channel-sessions/[id]/route.ts app/api/v1/channel-sessions/[id]/route.test.ts
git commit -m "feat(canais): limpa o webhook de QR ao excluir a conexão"
```

---

### Task 12: Medição ao vivo no FZAP, fixtures reais e prova visual (GATE)

Esta task é obrigatória antes de declarar o canal pronto. Sem instância FZAP real (ou token de admin para o modo gerenciado), os itens abaixo ficam explicitamente `PENDENTE` em `docs/integracao/fzap-canal.md` e a entrega **não** é fechada.

**Files:**
- Create: `scripts/fzap-sonda-contrato.mjs`
- Create: `tests/fixtures/fzap/*.json` (amostras redigidas, sem token/telefone real)
- Modify: `lib/channels/fzap/webhook.ts` (`FZAP_ACEITA_TOKEN_DO_CORPO` e parser conforme medido)
- Modify: `lib/channels/fzap/inbound.ts` / `lib/channels/adapters/fzap.ts` conforme o contrato real medido (mídia, receipt, ack)
- Modify: `lib/channels/capabilities.ts` (`confirmaAckPorMensagem` só vira `true` se `Receipt`/`ReadReceipt` entregar id de mensagem e o teste vivo confirmar a gravação)
- Test: `tests/unit/canal-fzap-contrato-vivo.test.ts` (lê fixtures redigidas e reproduz parser/ingestão)
- Create: `docs/testing/evidencias/2026-12-23-fzap/` com capturas da tela (sem dados reais de cliente)

- [ ] **Step 1: Escrever e rodar a sonda**

`scripts/fzap-sonda-contrato.mjs` (Node 22, sem dependências além de `fetch`):
```js
// Uso:
//   FZAP_BASE_URL=https://fzap.exemplo.com FZAP_ADMIN_TOKEN=... \
//   FZAP_INSTANCE_TOKEN=... FZAP_INSTANCE_ID=demo \
//   node scripts/fzap-sonda-contrato.mjs
// Nunca imprime headers de autenticação; redige token/secret/authorization
// em tudo o que grava em /tmp/fzap-sonda/<timestamp>.json.
import { mkdirSync, writeFileSync } from "node:fs";

const base = (process.env.FZAP_BASE_URL ?? "").replace(/\/+$/, "");
const admin = process.env.FZAP_ADMIN_TOKEN ?? "";
const instance = process.env.FZAP_INSTANCE_TOKEN ?? "";
if (!base) throw new Error("FZAP_BASE_URL obrigatório");
const redigir = (valor) => {
  if (!valor || typeof valor !== "object") return valor;
  if (Array.isArray(valor)) return valor.map(redigir);
  return Object.fromEntries(
    Object.entries(valor).map(([k, v]) => [
      k,
      /^(token|secret|authorization|x-fzap-secret)$/i.test(k) && typeof v === "string" ? "[redigido]" : redigir(v),
    ]),
  );
};
async function req(label, path, init = {}, auth = "instance") {
  const headers = { Accept: "application/json", ...(init.headers ?? {}) };
  if (auth === "instance" && instance) headers.token = instance;
  if (auth === "admin" && admin) headers.Authorization = admin;
  const res = await fetch(`${base}${path}`, { ...init, headers, redirect: "manual" });
  const texto = await res.text();
  let json = null;
  try { json = JSON.parse(texto); } catch {}
  return { label, status: res.status, headers: Object.fromEntries(res.headers), body: redigir(json ?? texto.slice(0, 2000)) };
}
const out = [];
if (instance) {
  out.push(await req("session/status", "/session/status"));
  out.push(await req("session/connect", "/session/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ immediate: true }) }));
  out.push(await req("webhook/list", "/webhook"));
}
if (admin) out.push(await req("admin/users(limit only GET)", "/admin/users", {}, "admin"));
mkdirSync("/tmp/fzap-sonda", { recursive: true });
const arquivo = `/tmp/fzap-sonda/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
writeFileSync(arquivo, JSON.stringify(out, null, 2));
console.log("sonda gravada em", arquivo, "itens:", out.length);
```

Depois, com a instância pareada a um número de teste, o operador:
1. Aponta um webhook temporário para a URL pública do CRM (ou para um receptor de inspeção) com `headers: { "x-fzap-secret": "..." }` e envia uma mensagem de texto, uma imagem, um áudio PTT e um documento;
2. Guarda a linha de `webhook_events_log` correspondente (corpo já redigido) e um recibo/reaction real;
3. Salva amostras em `tests/fixtures/fzap/` com `token`/`secret` substituídos por `[redigido]` e telefones/jids substituídos por valores fictícios.

- [ ] **Step 2: Fechar os pontos abertos com base nas amostras**

Checklist obrigatório (cada `✓` registrado em `docs/integracao/fzap-canal.md` com data e fixture):
- [ ] Formato real do envelope (JSON `{type,event,...}` vs `{event,timestamp,instanceId,data}` vs form-urlencoded) — o parser já aceita os dois documentados; se o real for outro, corrija parser + fixture + testes (nunca invente terceiro formato sem amostra).
- [ ] `x-fzap-secret` chega no POST? Se **sim**, mantenha `FZAP_ACEITA_TOKEN_DO_CORPO = false`; se **não**, mude para `true` (com data e comentário), registre que o fallback compara o `token` do corpo com o token decifrado da instância e garanta que o token nunca é arquivado (já há teste de redação).
- [ ] Formato de `Message` para texto/imagem/áudio/vídeo/documento: campos de legenda, `mimeType`, `fileName`, `base64`, `downloadURL` (ou outro); ajuste `extrairMensagemFzap` + fixtures + testes.
- [ ] Formato de `Receipt`/`ReadReceipt`: id(s), estado (`delivered`/`read`), participantes; ajuste `aplicarReciboFzap`; se entregar ack por mensagem de forma confiável, mude `confirmaAckPorMensagem` para `true` na matriz e teste.
- [ ] Resposta de `GET /chat/messages/{messageId}/media`: binário com `content-type`, JSON `{base64}`, JSON `{downloadURL}` ou outro (e `GET /chat/messages/{id}/media?force=`); implemente exatamente o formato medido em `fetchInboundMedia` + fixture/teste.
- [ ] Códigos HTTP reais de token inválido, desconectado, número inválido e rate limit: confirme o mapeamento de `http.ts` (`credencial`/`desconectado`/`destino_invalido`/`desacelerar`); se o FZAP devolver outro status, ajuste `motivoPorStatus` + teste.
- [ ] `POST /session/connect` em instância já pareada: devolve `loggedIn: true`? `GET /session/status` expõe `instanceId`? Se sim, preencha `fzap_instance_id` no modo manual; se não, mantenha nulo e confirme que `credenciaisDaInstanciaFzap` resolve por `fzap_base_url`.
- [ ] `POST /webhook`/`PUT /webhook/{id}`: confirmar que `active` não é necessário; se for, só então enviar `active: true` após medir que a API aceita.
- [ ] `POST /chat/react` e `POST /chat/markread`: confirmar campos (camelCase do OpenAPI) e se `id` do eco precisa de prefixo `me:`; ajuste adapter/teste.

- [ ] **Step 3: Criar o teste de contrato com as fixtures**

Crie `tests/unit/canal-fzap-contrato-vivo.test.ts` que lê cada JSON de `tests/fixtures/fzap/` e assevera:
```ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { lerEntregaFzap } from "@/lib/channels/fzap/webhook";

const DIR = join(__dirname, "..", "fixtures", "fzap");

describe("contrato vivo FZAP (amostras reais redigidas)", () => {
  const arquivos = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  it("há pelo menos uma amostra de mensagem, recibo e conexão", () => {
    expect(arquivos.length).toBeGreaterThanOrEqual(3);
  });
  for (const nome of arquivos) {
    it(`parser aceita e classifica ${nome}`, () => {
      const bruto = readFileSync(join(DIR, nome), "utf8");
      expect(bruto).not.toMatch(/"token"\s*:\s*"(?!\[redigido\])[^"]{8,}/);
      const r = lerEntregaFzap(bruto, new Headers({ "content-type": "application/json" }));
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.envelope.tipo).not.toBe("undefined");
    });
  }
});
```
(Se a amostra for form-urlencoded, salve com metadado de content-type e passe no `Headers`; ajuste o teste para ler o metadado.)

- [ ] **Step 4: Prova visual com instância real e ambiente estilo VPS**

Com a app rodando (build + `.env` apontando para Supabase local e FZAP real ou acessível), logado como admin:
1. Conexões → aba do canal → conectar manual (URL + token) e/ou gerenciado (com env);
2. Capturar estado inicial, QR (se pedir), tela `WORKING`;
3. Enviar/receber texto, imagem, áudio/PTT, documento e vídeo; conferir no Inbox; reação e marcar como lido; recibo de entrega/leitura; reconectar/status;
4. Desconectar e confirmar que o webhook sumiu no servidor FZAP e a instância **continua** loginada (não chamar logout/reset/delete);
5. Salvar capturas em `docs/testing/evidencias/2026-12-23-fzap/` (sem dados reais de cliente; use número de teste) e linkar no doc de integração;
6. Se a instância não estiver disponível, registrar `PENDENTE DE MEDIÇÃO` no doc e não fechar a entrega.

- [ ] **Step 5: Rodar a suíte de contrato e adapter**

Run: `pnpm vitest run tests/unit/canal-fzap-contrato-vivo.test.ts tests/unit/canal-fzap-adapter.test.ts tests/unit/canal-fzap-inbound.test.ts`
Expected: PASS com as fixtures reais redigidas.

- [ ] **Step 6: Commit**

```bash
git add scripts/fzap-sonda-contrato.mjs tests/fixtures/fzap tests/unit/canal-fzap-contrato-vivo.test.ts lib/channels/fzap lib/channels/adapters/fzap.ts lib/channels/capabilities.ts docs/testing/evidencias/2026-12-23-fzap docs/integracao/fzap-canal.md
git commit -m "test(canais): congela contrato vivo do FZAP e prova em tela"
```

---

### Task 13: Documentação de integração, guias embutidos, skills sync, fragmento e verificação final

**Files:**
- Create: `docs/integracao/fzap-canal.md`
- Create: `docs/architecture/canal-fzap.md`
- Modify: `docs/index.md` (linha em integração e/ou arquitetura)
- Modify: `.agents/skills/deskcomm-instalar/SKILL.md`
- Modify: `.agents/skills/deskcomm-operacao/SKILL.md` e `references/funcionalidades/canais.md`
- Modify: `.agents/skills/deskcomm-cliente-novo/SKILL.md`
- Create: `.changes/canal-fzap.md`
- Modify (via script): `.claude/skills/**`, `lib/mcp/guia/conteudo.gerado.ts` (`pnpm skills:sync`)
- Test: `pnpm test:unit` (inclui `skills-embutidas`, `documentacao-aponta-para-o-que-existe`, `env-example-sync`)

**Conteúdo obrigatório de `docs/integracao/fzap-canal.md`:**
- Data (23/12/2026), escopo v1 e não-objetivos copiados da spec.
- Matriz `Endpoint → confirmado no OpenAPI/docs → conflito → medido ao vivo` para: `/admin/users`, `/session/connect`, `/session/status`, `/session/qr`, `/webhook` POST/PUT/DELETE, `/chat/send/{text,image,audio,document,video}`, `/chat/react`, `/chat/markread`, `/chat/messages/{id}/media`, `/chat/send/status`, `/chat/messages`.
- Seção de conflitos documentados: camelCase do OpenAPI vs PascalCase em `chat.md`; envelope `{event,timestamp,instanceId,data}` vs `{type,event,...,token}`/form-urlencoded; `WebhookSet` sem `active`; ausência de HMAC; `x-fzap-secret` é hipótese de design até medição; `headers` de saída.
- Seção `PENDENTE DE MEDIÇÃO` listando o que a Task 12 fechou/não fechou (nunca escrever "confirmado" sem amostra).
- Decisão de segurança: nunca `/session/logout`, `/session/reset`, `DELETE /admin/users`; fallback `token` desligado por padrão; redação antes do arquivo.
- Amostras redigidas (ou link para fixtures `tests/fixtures/fzap/`), sem token/telefone real.
- Evidência visual da Task 12 (links/capturas) ou `PENDENTE`.

**Conteúdo de `docs/architecture/canal-fzap.md`:** diagrama em Mermaid do fluxo inbound (webhook genérico → arquivo redigido → `fzapInbound` → ingestão → efeitos) e outbound (handler → `getAdapter("fzap")` → `/chat/send/*`), e da aba (Conexões → rota neutra → `lib/channels/fzap/connect`).

**Guias embutidos (editar SEMPRE `.agents/skills`, depois rodar `pnpm skills:sync`):**
- `deskcomm-instalar/SKILL.md`: na seção de variáveis/opcionais, acrescentar em português simples:
  "Canal FZAP (opcional): `FZAP_BASE_URL` e `FZAP_ADMIN_TOKEN` só habilitam o botão de criar uma instância pela tela de Conexões. Deixe vazias se o cliente já tem a instância ou vai conectar manualmente; não são exigidas para instalar nem atualizar e não mudam nada em quem não usa."
- `deskcomm-operacao/SKILL.md` e `references/funcionalidades/canais.md`: acrescentar "Conexões → aba do servidor de WhatsApp (rótulo vindo do servidor): conectar manualmente com URL e token da instância ou criar instância quando a instalação tem o modo gerenciado; o QR aparece quando o aparelho ainda não está pareado; Desconectar remove só o recebimento no CRM, a instância no servidor continua conectada. Não peça nem repita token."
- `deskcomm-cliente-novo/SKILL.md`: acrescentar "Na configuração de número, ofereça o canal FZAP quando o cliente já tiver uma instância FZAP (peça URL e token da instância pelo fluxo seguro, nunca em chat) ou quando a instalação tiver `FZAP_BASE_URL`/`FZAP_ADMIN_TOKEN` para criar a instância; o WAHA continua sendo o canal por QR existente e não é migrado automaticamente."
- Rodar `pnpm skills:sync` (regrava `.claude/skills` e `lib/mcp/guia/conteudo.gerado.ts`); conferir `pnpm skills:sync --check`.

**Fragmento `.changes/canal-fzap.md`:**
```markdown
---
impacto: capacidade_nova
secao: adicionado
titulo: Conexão de WhatsApp pelo canal FZAP (API nativa, QR e webhook)
---
Conexões ganha uma aba para conectar um número pelo servidor FZAP: o operador pode informar a URL e o token de uma instância que já existe ou criar a instância quando a instalação define `FZAP_BASE_URL` e `FZAP_ADMIN_TOKEN`. O pareamento mostra o QR, o status vivo e a saúde do número; texto, imagem, áudio, documento, vídeo, reação, leitura e recibos entram e saem pelo mesmo fluxo de conversa. Quem não usa o canal não tem nenhuma mudança — o WAHA e os demais canais continuam iguais, e a instância no servidor não é deslogada nem apagada ao desconectar.
```

**Atualização do índice e mapa:** em `docs/index.md`, acrescentar `integracao/fzap-canal.md` e `architecture/canal-fzap.md` nas tabelas respectivas; atualizar `docs/testing/user-journey-map.md` com a jornada "Conectar WhatsApp pelo servidor FZAP → QR → envio/recebimento → desconectar" apontando para o doc/evidências.

- [ ] **Step 1: Escrever os documentos e editar os guias**

Crie/edite os arquivos acima com o conteúdo descrito (sem placeholder; se algum item da Task 12 ficou pendente, escreva `PENDENTE DE MEDIÇÃO — [o que falta]` explicitamente).

- [ ] **Step 2: Sincronizar as skills e rodar gates de documentação**

Run:
```bash
pnpm skills:sync
pnpm skills:sync --check
pnpm vitest run tests/unit/skills-embutidas.test.ts tests/unit/documentacao-aponta-para-o-que-existe.test.ts tests/unit/env-example-sync.test.ts
```
Expected: PASS; `.claude/skills` e `lib/mcp/guia/conteudo.gerado.ts` sincronizados.

- [ ] **Step 3: Rodar a verificação completa**

Run:
```bash
pnpm gov:verify
pnpm test:db
```
Expected: PASS (typecheck, lint, lint:channels, lint:role-rank, unit; invariantes de banco + baseline). `pnpm test:shell` **não** roda porque packaging/Dockerfile/compose/hostgator não foram tocados; se algum foi tocado, rode também.

- [ ] **Step 4: Revisar o release**

Run: `pnpm release:conferir`
Expected: fragmento válido (`capacidade_nova`, seção adicionado) e nenhuma promessa de número de versão no fragmento. Se o comando exigir a versão no fragmento, seguir o formato vigente em `.changes/*.md` sem inventar número; o cálculo é do script.

- [ ] **Step 5: Commit final**

```bash
git add docs/integracao/fzap-canal.md docs/architecture/canal-fzap.md docs/index.md docs/testing/user-journey-map.md .agents/skills .claude/skills lib/mcp/guia/conteudo.gerado.ts .changes/canal-fzap.md
git commit -m "docs(canais): contrato, guias e fragmento de release do FZAP"
```

---

## Self-review do plano

- **Cobertura da spec:** provider e listas exaustivas (Task 3); credenciais/schema/RLS/trigger (Tasks 1 e 4); conexão gerenciada e manual, QR/status, reconexão, desconexão sem logout/reset/delete (Tasks 8 e 9); webhook genérico com auth fail-closed, redação e ingestão de texto/mídia/ack/reação/status (Tasks 5 e 6); envio texto/mídia/áudio/voz, reação/markread, health e mídia recebida (Task 7); tela, aba e i18n (Task 10); limpeza na exclusão da conexão (Task 11); medição ao vivo/fixtures/prova visual (Task 12); docs/guias/skills/changes/verificação (Task 13). Itens de contrato não confirmados estão explicitamente gateados na Task 12, sem lógica silenciosa.
- **Placeholders:** não há “TODO/TBD”; os passos com código trazem algoritmos, assinaturas, schemas e testes. Onde a medição real decide um detalhe (envelope, mídia, receipt, códigos), o passo diz exatamente qual código/arquivo/fixture alterar e que a entrega não fecha sem a Task 12.
- **Consistência de tipos/assinaturas:** `sessionRef` do FZAP é `fzap_instance_id ?? fzap_base_url`, usado por `credenciaisDaInstanciaFzap`, adapter e status; `modoGerenciadoFzap` só é lido pelo provisionamento gerenciado; o barrel neutro expõe apenas símbolos sem nome de provider para rota/tela/rota de exclusão; `FZAP_ACEITA_TOKEN_DO_CORPO` é único ponto de fallback; `webhook_events_log` recebe provider da sessão e nunca token.
- **Doutrina:** nomes de provider limitados a `lib/channels/` (+ `scripts/lint-channels.pattern.ts`), migração tripla idempotente, `requireSupportWrite`/RBAC/Zod/`ok()`/`fail()`/`audit()`, `organization_id` da sessão, env nos dois lugares, `.changes/` e guias sincronizados. `pnpm test:shell` fica fora apenas porque packaging não muda.


<｜DSML｜ calls>
<｜DSML｜ invoke name="shell">
<｜DSML｜ parameter name="command" string="true">grep -rn "readExternalIds\|markread\|markRead" lib/channels lib/messaging app/api/v1/messages --include='*.ts' | head -60; grep -rn "marcaLidasPorMensagem" lib app --include='*.ts' | head -30