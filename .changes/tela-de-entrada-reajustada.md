---
impacto: nada_mudou
secao: alterado
titulo: A tela de entrada ganha títulos em negrito, mais respiro entre os campos e erros anunciados junto do campo
---

Login, cadastro, recuperação de senha, troca de senha e verificação em duas etapas (a fachada `app/(public)`) continuam com o logo da instalação no centro, no mesmo tamanho de antes (até 80 px de altura e 192 px de largura), e nenhum texto novo: a primeira tela de uma instalação revendida segue mostrando só a marca dela e o formulário. O que muda é o acabamento: o bloco de logo e formulário fica centrado na altura também no celular (a altura acompanha a barra do navegador), o logo fica 40 px acima do título, os títulos passam a ter peso 700, e o espaço entre os campos aumentou (`space-y-5`, rótulo e campo em `space-y-2`). No login, as mensagens de erro do e-mail e da senha passam a ser anunciadas pelo leitor de tela junto do campo (`aria-describedby`), e a ordem de Tab (e-mail, senha, mostrar senha, entrar) não mudou.

Contribuição de @strnchn.
