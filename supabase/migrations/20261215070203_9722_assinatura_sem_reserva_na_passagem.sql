-- manifest: **Motivo e origem novos na passagem para humano: a assinatura do ChatGPT caiu e não havia reserva (issue #3371).** O CHECK de `passagens_de_atendimento.motivo_codigo` aceita `assinatura_indisponivel`, e o de `origem` aceita `assinatura_sem_reserva`, gravados quando o provedor `openai-assinatura` recusa a chamada — cota da janela de uso, que chega como HTTP 400, login expirado, 5xx ou rede — e a empresa não tem chave de reserva cadastrada. Antes a decisão `passar_para_humano` de `decidirQuedaDaAssinatura` não tinha executor: o turno relançava o erro, o job era descartado e o cliente ficava sem resposta até alguém trocar o provedor à mão (medido em produção em 23/10/2026: ~30 min). Só alarga o vocabulário: nenhuma linha existente viola os CHECKs novos. Par de `MOTIVOS_DA_PASSAGEM`/`FRASE_DO_MOTIVO`/`ORIGENS_DA_PASSAGEM` em `lib/escalacao/passagem.ts`, cobrado por `tests/invariants/vocabulario-banco-x-typescript.test.ts`. No `baseline.sql`, os valores entram nos blocos únicos das duas constraints (e nos CHECKs inline do `create table`); o apêndice só registra isso em comentário.

-- MOTIVO E ORIGEM NOVOS NA PASSAGEM: `assinatura_indisponivel` / `assinatura_sem_reserva`
--
-- O provedor `openai-assinatura` (ChatGPT por assinatura) pode recusar a chamada
-- sem que nada esteja errado com a empresa: a janela de uso da assinatura acaba,
-- o login expira, o provedor devolve 5xx. Quando não há chave de reserva
-- cadastrada, o turno não tem como responder e o cliente ficaria calado — foi o
-- que aconteceu em 23/10/2026, com o limite chegando como HTTP 400 e o agente
-- sem responder por ~30 minutos.
--
-- A passagem por esta causa NÃO é `orcamento_de_ia`: ali o que acaba é o teto de
-- gasto da organização, decidido por quem opera. Aqui o que acaba é a janela do
-- provedor, e a frase do cartão precisa dizer isso — são ações diferentes de
-- quem assume (reconectar a assinatura, não mexer no orçamento).
--
-- Par obrigatório de `lib/escalacao/passagem.ts` (`MOTIVOS_DA_PASSAGEM`,
-- `FRASE_DO_MOTIVO` e `ORIGENS_DA_PASSAGEM`): TS e banco mudam no MESMO commit,
-- ou o INSERT falha com 23514 no caminho pouco exercitado.
--
-- Drop e add num bloco DO: o update.sh aplica sem ON_ERROR_STOP e em
-- autocommit; soltos, um add que falhasse deixaria a tabela sem a constraint.

do $$
begin
  alter table public.passagens_de_atendimento
    drop constraint if exists passagens_de_atendimento_origem_check;
  alter table public.passagens_de_atendimento
    add constraint passagens_de_atendimento_origem_check
    check (origem in (
      'pedido_explicito','opt_out_provavel','ferramenta_do_modelo',
      'teto_de_gasto','teto_do_anonimo','caso_escalado','sentimento','legado_pedido',
      'legado_juridico','legado_etapa','legado_confianca','legado_teto',
      'mcp_externo','runtime_nativo','assinatura_sem_reserva'));

  alter table public.passagens_de_atendimento
    drop constraint if exists passagens_de_atendimento_motivo_codigo_check;
  alter table public.passagens_de_atendimento
    add constraint passagens_de_atendimento_motivo_codigo_check
    check (motivo_codigo in (
      'requested_human','suspected_optout','orcamento_de_ia','teto_do_visitante_anonimo',
      'low_sentiment','low_confidence','critical_stage','legal_mention','refund_mention',
      'caso_escalado','verificacao_manual','restricao_comercial','assinatura_indisponivel'));
end $$;

notify pgrst, 'reload schema';
