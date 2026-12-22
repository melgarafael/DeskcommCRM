---
impacto: capacidade_nova
secao: adicionado
titulo: Canal de recados de quem mantém o sistema, ainda dormente nesta versão
---

O sistema ganhou um canal de recados de quem o mantém: avisos sobre o sistema (correções, falhas de segurança, versões novas) e, separadamente, oportunidades de parceiros, que são conteúdo comercial. Só quem administra a instalação vê; quem atende não vê, e numa instalação com marca própria as oportunidades não aparecem.

**Nesta versão o canal vem dormente.** A lista de chaves públicas que vem dentro do sistema está vazia, então ele não busca nada, não mostra faixa nem ícone, e a tela Configurações › Recados não aparece. Nada muda para quem opera a VPS, e não há nada a fazer.

Quando uma versão futura trouxer a chave, o sistema passa a baixar um arquivo assinado do GitHub, só quando alguém que administra abre o sistema. O normal é no máximo uma busca a cada 6 horas; ela sai antes disso 1 hora depois de uma busca que falhou, quando o sistema reinicia e quando alguém desliga e religa os recados. O pedido não leva nome, conversa, cliente nem a versão do sistema. A primeira busca só sai um dia depois de o aviso de estreia aparecer no topo da tela, ou antes, se quem administra pedir para ver.

Para desligar: Configurações › Recados (tudo, ou só um dos tipos), ou `RECADOS_GERAL=desligado` no `.env`, que a tela não consegue religar. Detalhes na seção de privacidade do README.
