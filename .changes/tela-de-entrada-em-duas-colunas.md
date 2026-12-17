---
impacto: capacidade_nova
secao: alterado
titulo: A tela de entrada ganha duas colunas, com o formulário à esquerda e um painel de apresentação à direita
---

Login, cadastro e recuperação de senha (a fachada `app/(public)`) agora usam a altura inteira da tela. Em telas largas (a partir de `lg`), o logo da instalação fica no canto superior esquerdo e o formulário, sem card, ocupa uma coluna de 25 rem centrada na altura; à direita, um painel sobre `bg-surface-elevated` resume em três linhas o que o produto faz (conversas num só lugar, funil, agentes de IA), sem nome de marca, para a instalação continuar white-label. No tablet e no celular o painel some e o logo fica centralizado, 40 px acima do título, com logo e formulário num bloco só no meio da tela.

Quem usa **logo próprio** vê a diferença: a altura máxima do logo na fachada caiu de 80 para 56 px (`max-h-14`) e o logotipo padrão do produto, de 48 para 40 px (`h-10`), porque agora ele fica no canto. A largura máxima (12 rem) e a regra de nunca ampliar arquivo pequeno continuam, assim como o chip branco do logo no tema escuro.

Os títulos das telas de acesso passam a ter peso 700 e, em telas largas, alinham à esquerda; o ritmo entre campos ficou em `space-y-5` (rótulo e campo em `space-y-2`). No login, o link «Esqueci minha senha» continua abaixo do botão «Entrar», agora centralizado no rodapé junto de «Não tem conta? Criar conta», e a ordem de Tab (e-mail, senha, mostrar senha, entrar) não mudou. As mensagens de erro dos campos do login passam a ser anunciadas junto do campo (`aria-describedby`). Nomes acessíveis, `data-testid` do logo e banners de erro continuam como estavam. As frases novas têm tradução para o espanhol.

Contribuição de @strnchn.
