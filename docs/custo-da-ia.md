# Quanto a IA custa — pelas telas

Para quem usa o painel e quer responder a pergunta que mais chega: **"quanto a
IA custa por cliente?"** — sem abrir SQL. As telas do grupo **IA › Acompanhar
o agente** respondem quase tudo; este guia mostra onde clicar.

Sem preço escrito à mão aqui: preço muda, a tela não mente. Tudo o que você vê
nos valores vem de `llm_calls.cost_cents`, calculado pela tabela de preços do
próprio código.

## Uso e orçamento — o total do período

Abra **IA › Acompanhar o agente › [Uso e orçamento](/app/ai/usage)**.

A tela mostra:

- o **custo no período** e o **custo médio por turno**;
- o **teto de gasto do mês** — o teto vira à meia-noite no **fuso da empresa**,
  não no seu (#6149).

É a tela para responder "quanto gastei este mês" e para acompanhar se o uso
está encostando no teto.

## Execuções — cada chamada, uma a uma

Abra **IA › Acompanhar o agente › [Execuções](/app/ai/runs)**.

Cada linha é uma chamada que a IA fez, com o que deu certo e — quando falhou —
o que aconteceu. Duas leituras úteis para custo:

- **Assinatura × chave paga:** quando a assinatura do ChatGPT caiu e a chamada
  saiu pela chave paga da OpenAI, a execução mostra o **selo da reserva** e o
  **motivo da queda** (#6353). É aqui que você vê se um custo inesperado veio
  de chamadas fora da assinatura.
- **Agrupe por propósito** para achar o ponto da IA que mais consome — o mesmo
  nome aparece no runbook de SQL, se você precisar descer um nível.

## Testar o agente — o custo de um teste

Depois de cada teste do agente, o painel de teste mostra **quantos tokens o
teste usou e quanto custou** (#6768). Use antes de colar um prompt novo em
produção: o custo do teste já aparece na hora, sem esperar a tela de uso
atualizar.

## Custo médio de cada atendimento

O total por atendimento ("quanto custa um cliente") cruza turnos com chamadas
auxiliares e não tem tela própria hoje. O caminho pronto está no
[`runbook de custo e latência`](runbooks/medir-custo-e-latencia-da-ia.md),
**seção 2 — "Atendimentos por dia e custo médio de cada um"**. Aviso honesto:
ali é SQL, rodado na VPS.

---

## Resumo

| Pergunta | Onde clicar |
|---|---|
| Quanto gastei no mês? | **Uso e orçamento** |
| Por que o custo subiu hoje? | **Execuções** (selo da reserva + motivo) |
| Quanto custa testar um prompt? | Painel de **Testar** |
| Quanto custa cada atendimento? | Runbook de custo, seção 2 (SQL) |
