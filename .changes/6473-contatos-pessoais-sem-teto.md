---
impacto: nada_mudou
secao: corrigido
titulo: Contatos pessoais: privacidade vale para qualquer quantidade, sem teto de ids
---

Quando a organização passava de cerca de 135 contatos marcados como pessoais (ou de 500 no limite interno), o corte que escondia as conversas pessoais nas abas de trabalho deixava de incluir os contatos que sobraram: conversas de outras pessoas voltavam a aparecer em Automático, Fila, Minhas, Todas, Fechadas e Arquivadas, com nome, horário e prévia da última mensagem, e as contagens dos badges não batiam com as listas. O mesmo corte limitava chamadas, histórico de voz e negócios. Agora a regra é decidida no banco por campos calculados do Postgres (mesmo padrão do marcador do contato), sem lista de ids na URL e sem limite de quantidade: o pessoal de outra pessoa nunca aparece para ninguém, admin e gerente incluídos, e o dono continua vendo todos os seus na aba Pessoal. Contatos sem dono não aparecem para ninguém, e chamadas/negócios sem contato vinculado continuam aparecendo. As abas e os badges passam a contar o mesmo conjunto para qualquer número de contatos pessoais. A atualização aplica uma migration idempotente e não exige ação na VPS.
