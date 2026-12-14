---
impacto: capacidade_nova
secao: alterado
titulo: A Equipe oferece dois papéis — Atendente e Administrador — e a API recusa os outros
---

O seletor de papel da Equipe (na lista de membros, no convite, na criação de pessoa com senha provisória e no wizard de onboarding) passa a oferecer **dois papéis: Atendente e Administrador**. A dúvida entre Gerente e Administrador era o que a decisão veio resolver: os dois eram a mesma pessoa com mais ou menos acesso.

A regra vale no servidor, não só na tela: as rotas de convite, de criação de pessoa e de troca de papel recusam `manager` e `viewer` com 422 e uma frase que explica o porquê. Sem isso, "dois papéis" seria só o que o `<Select>` desenha, e a primeira integração que chamasse a API criaria Gerente de novo.

Nada muda sozinho para quem já está usando: quem hoje é Gerente ou Somente leitura **mantém o vínculo** e continua vendo o próprio papel no seletor até alguém trocar — mas a única saída oferecida é um dos dois papéis. O banco não foi tocado: o CHECK de `user_organizations.role` continua com os quatro valores, e convites já emitidos para `manager` continuam sendo aceitos.

Contribuição de @webtecnica (#__PR__), a partir da issue #6103.
