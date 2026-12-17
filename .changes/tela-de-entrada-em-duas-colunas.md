---
impacto: capacidade_nova
secao: alterado
titulo: A tela de entrada ganha duas colunas, com o formulário à esquerda e um painel de apresentação à direita
---

Login, cadastro e recuperação de senha (a fachada `app/(public)`) agora usam a altura inteira da tela. Em telas largas (a partir de `lg`), o logo da instalação fica no canto superior esquerdo e o formulário, sem card, ocupa uma coluna de 25 rem centrada na altura; à direita, um painel sobre `bg-surface-elevated` resume em três linhas o que o produto faz (conversas num só lugar, funil, agentes de IA), sem nome de marca, para a instalação continuar white-label. No tablet e no celular o painel some e o logo fica centralizado no alto, com o formulário em largura total.

No login, o link «Esqueci minha senha» passou para a linha do rótulo da senha, à direita, e o rodapé ficou só com «Não tem conta? Criar conta». Os títulos das telas de acesso passam a ter peso 700 e, em telas largas, alinham à esquerda; o ritmo entre campos ficou em `space-y-5` (rótulo e campo em `space-y-2`). Nomes acessíveis, `data-testid` do logo, chip branco do logo no tema escuro e banners de erro continuam como estavam. As frases novas têm tradução para o espanhol.
