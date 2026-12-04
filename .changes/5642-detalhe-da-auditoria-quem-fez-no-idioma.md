---
impacto: nada_mudou
secao: corrigido
titulo: Painel da plataforma › detalhe da Auditoria mostra "Quem fez" no idioma da tela
---

No detalhe de um registro da Auditoria no painel da plataforma, o título do cartão de quem realizou
a ação aparecia fixo em inglês como "Actor", mesmo com a tela em português ou espanhol.

Agora o título usa o dicionário do idioma ativo: exibe "Quem fez" em português e "Quién lo hizo" em
espanhol, mantendo "Tenant" como está.

Nada muda em quem já opera uma instalação: é apenas o texto exibido na tela.

Contribuição de @starflowerH, a partir da issue #5642.
