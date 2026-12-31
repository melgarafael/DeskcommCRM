# Trabalhadores: as jornadas pela tela

Capturas das specs `tests/e2e/trabalhadores-*.spec.ts`, com o build de produção, um banco novo criado do `supabase/baseline.sql` e dados fictícios. O fornecedor de IA é simulado: as telas provam o fluxo, e não a qualidade das respostas.

Para refazer, rode as specs (o ambiente está em `docs/testing/user-journey-map.md`). Para mexer num ambiente pronto, `pnpm demo:trabalhadores`.

## 1. Montar a operação a partir de uma empresa vazia

- `1-primeiro-uso.png`: o módulo recém-ligado, sem nada feito.
- `1-proposta.png`: agente, funil, tipos de agendamento e horários numa proposta só, antes de aprovar.
- `1-aplicada.png`: a mesma proposta depois de aprovada e aplicada.
- `1-retorno-proposto.png`: a sequência de retornos proposta.
- `1-retornos.png`: a sequência em Follow-ups.
- `1-inscricao-proposta.png`: a inscrição de contatos, que é uma decisão separada.
- `1-retorno-andou.png`: a sequência em andamento.

## 2. Analisar conversas

- `2-amostra.png`: leitura por amostra, com a cobertura.
- `2-completa.png`: todas as conversas do período, em lotes.
- `2-continua.png`: só a conversa que chegou depois.

## 3. Corrigir um agente

- `3-delegada.png`: o achado virou um pedido de correção.
- `3-rejeitada.png`: correção recusada, com o motivo. O agente não mudou.
- `3-lado-a-lado.png`: a versão atual e a nova, pergunta a pergunta.
- `3-segurada.png`: a nova piorou numa pergunta, e a publicação foi recusada.
- `3-liberada.png`: a pessoa liberou aquela pergunta, com motivo.
- `3-publicada.png`: a versão aprovada no ar.
- `3-desfeita.png`: a mudança desfeita.

## 4. Mover um lote de negócios

- `4-lote.png`: a prévia do lote.
- `4-lote-celular.png`: a mesma prévia no celular.
- `4-aplicada.png`: o lote aplicado, com quem respondeu depois da prévia de fora.
- `4-resultado.png`: o que aconteceu com os negócios movidos.

## 5. O dia a dia

- `5-ao-vivo.png`: a tarefa enquanto é executada.
- `5-quadro.png`: as tarefas em quadro.
- `5-equipe.png`: a equipe.
- `5-rotina-nova.png`: uma rotina nova.
- `5-rotina-historico.png`: o que a rotina criou e o que pulou.
- `5-sem-rede.png`: a internet caiu com a tarefa aberta.
- `5-rede-voltou.png`: a tela retomou de onde estava.
- `5-gerente.png`: o que o gerente vê.
- `5-atendente.png`: o atendente não entra.
- `5-celular.png`: o Início no celular.
- `5-celular-nova.png`: pedir uma tarefa.
- `5-celular-tarefas.png`: a lista.
- `5-celular-tarefas-ver-quadro.png`: o quadro.
- `5-celular-tarefas-detalhe.png`: o detalhe.
- `5-celular-equipe.png`: a equipe.
- `5-celular-rotinas.png`: as rotinas.
- `5-celular-aprovacoes.png`: as aprovações.
- `5-celular-resultados.png`: os resultados.
