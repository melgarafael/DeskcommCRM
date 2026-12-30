---
impacto: nada_mudou
secao: corrigido
titulo: O nome de cada seletor leva ao seletor no roteador e no agente
---

No editor do roteador, os nomes "Agente que atende" e "Fluxo de atendimento (opcional)" não apontavam para o seletor ao lado; no editor do agente, o mesmo acontecia com "Quantos atendimentos ao mesmo tempo". Clicar no nome não levava a ele, e o leitor de tela não anunciava qual seletor era qual. Agora cada nome leva ao seletor da própria linha, mesmo com duas intenções no roteador. Crédito: @Goldloli.

Refs #7315.
