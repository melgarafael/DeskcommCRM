---
impacto: capacidade_nova
secao: adicionado
titulo: O canal de recados de quem mantém o sistema passa a funcionar
---

O canal de recados existia desde a versão 1.173.0, mas dormia: faltavam as chaves que conferem a assinatura dos recados. Esta versão traz as chaves, e o canal passa a funcionar em toda instalação.

**O que muda na tela de quem administra a instalação.** No primeiro acesso depois de atualizar, aparece uma faixa no topo apresentando o canal, com as opções de ver como funciona, desligar ou manter só os avisos sobre o sistema. O cabeçalho ganha o ícone de recados, e Configurações ganha a tela Recados. Quem atende não vê nada disso.

**O que muda na rede.** O sistema passa a baixar um arquivo assinado do GitHub, no máximo uma vez a cada 6 horas e só quando alguém que administra abre o sistema. O pedido não leva nome, conversa, cliente nem a versão do sistema. A primeira busca só sai um dia depois de a faixa de estreia aparecer, ou antes, se quem administra pedir para ver.

**Para desligar.** Em Configurações › Recados (tudo, ou só um dos tipos), ou com `RECADOS_GERAL=desligado` no `.env`, que a tela não consegue religar. Com tudo desligado, o sistema não busca mais nada. Não há nada a fazer para atualizar.

Detalhes na seção de privacidade do README.
