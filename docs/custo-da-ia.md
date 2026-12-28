# Quanto a IA custa — pelas telas

Para quem usa o painel e quer responder a pergunta que mais chega: **"quanto a
IA custa por cliente?"** — sem abrir SQL. As telas da seção **Acompanhar o
agente** respondem quase tudo; este guia mostra onde clicar.

Elas não ficam no menu lateral: abra **Agente de IA › Ver tudo em IA** e
procure a seção **Acompanhar o agente**. As duas telas pedem papel de
**gerente ou admin**.

Sem preço escrito à mão aqui: preço muda, a tela não mente. Tudo o que você vê
nos valores vem de `llm_calls.cost_cents`, calculado pela tabela de preços do
próprio código.

## Uso e orçamento — o total do período

Abra **Agente de IA › Ver tudo em IA**, seção **Acompanhar o agente** ›
**Uso e orçamento** (endereço `/app/ai/usage`, depois do domínio da sua
instalação).

A tela mostra:

- o **custo no período** e o **custo médio por turno**;
- o card **Tokens no período**, com o total de tokens do período e, logo
  abaixo, quanto foi **de entrada** e quanto foi **de saída**. A entrada já
  inclui o que veio do cache. O número soma a empresa inteira, não cada cliente
  atendido;
- o card **Orçamento mensal de IA**, com o limite de gasto do mês. O mês do
  gasto vira à meia-noite do dia 1º no **fuso da empresa**, não no seu (#6149);
- os filtros **Agente** e **Tipo de uso**, que separam o custo por agente e por
  ponto da IA — é assim que você acha o ponto que mais consome. No runbook de
  SQL, o mesmo recorte é a coluna `llm_calls.purpose`, se você precisar descer
  um nível.

É a tela para responder "quanto gastei este mês" e para acompanhar se o uso
está encostando no limite.

Quando o modelo em uso não tem preço conhecido pelo produto, o custo dessas
chamadas não entra na conta e o card avisa: **"Parte do que a IA gastou este
mês não entra nesta conta…"**. Com esse aviso na tela, o número mostrado é
menor que o real; acompanhe o gasto também no painel do seu provedor de IA.

## Execuções — cada chamada, uma a uma

Abra **Agente de IA › Ver tudo em IA**, seção **Acompanhar o agente** ›
**Execuções** (endereço `/app/ai/runs`).

Cada linha é uma chamada que a IA fez, com o que deu certo e — quando falhou —
o que aconteceu. A leitura útil para custo:

- **Assinatura × chave paga:** quando a assinatura do ChatGPT caiu e a chamada
  saiu pela chave paga da OpenAI, a execução mostra o selo **reserva da
  assinatura** e o **motivo da queda** (#6353). É aqui que você vê se um custo
  inesperado veio de chamadas fora da assinatura.

## Teste do agente — o custo de um teste

Abra **Agente de IA › Agentes**, entre no agente e vá à aba **Teste** (ela fica
liberada depois que o agente tem uma versão). Depois de cada teste, o painel
mostra **Tokens in/out** e **Custo (cents)** do teste (#6768). Use antes de
colar um prompt novo em produção: o custo do teste já aparece na hora, sem
esperar a tela de uso atualizar.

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
| Quantos tokens a IA usou no período? | **Uso e orçamento**, card **Tokens no período** |
| Qual ponto da IA mais consome? | **Uso e orçamento**, filtro **Tipo de uso** |
| Por que o custo subiu hoje? | **Execuções** (selo da reserva + motivo) |
| Quanto custa testar um prompt? | Aba **Teste** do agente |
| Quanto custa cada atendimento? | Runbook de custo, seção 2 (SQL) |
