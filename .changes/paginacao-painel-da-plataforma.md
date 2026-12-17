---
impacto: capacidade_nova
secao: alterado
titulo: O painel da plataforma ganha o mesmo rodapé paginado das demais tabelas
---

No painel de quem administra a instalação, **Usuários**, **Organizações**,
**Incidentes**, **Administradores**, **Auditoria**, **LGPD**, **Uso por empresa**
e **Clientes da cobrança** passam a usar o mesmo rodapé: 20, 50 ou
100 por página, "Mostrando x–y de N" e páginas numeradas. Auditoria e LGPD, que
só paginam por cursor, avançam e voltam pelas páginas sem inventar um total.

As colunas de usuários e administradores ordenam ao clique, e a ordem vale para
a lista inteira. A coluna de papel ordena pela hierarquia (`viewer` antes de
`admin`), não pela ordem alfabética. Os incidentes continuam abrindo pelos mais
recentes; ao clicar na coluna Severidade, a ordem segue a gravidade (`info`,
`warning`, `critical`, ou o inverso), não o alfabeto.

Crédito: @rrfj10.
