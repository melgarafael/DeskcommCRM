---
impacto: exige_acao
secao: alterado
titulo: Configurar o assistente de IA pelo MCP pede a permissão de configuração do token
---

Pelo MCP, ler as instruções e os turnos de um assistente, salvar rascunho,
testar, publicar e voltar a uma versão anterior pedem do token, além do papel de
administrador, a permissão de configuração: `config:read` para ler e
`config:write` para alterar. É a mesma regra da API. Ler e anotar os
aprendizados da empresa, listar os materiais e listar as sugestões de melhoria
pedem o mesmo: papel de administrador e a permissão de configuração. O
assistente que atende os clientes continua lendo e anotando aprendizados como
antes, e `crm_get_guide` informa em `seu_token.configura` o que o token alcança.

## Requer atenção

Se um aplicativo seu, conectado com token (Claude Code, Codex, uma automação),
lê ou edita o assistente de IA, os aprendizados da empresa ou a lista de
materiais, crie um token novo para ele. Em Configurações, na seção Dados e
acesso, abra API Tokens e clique em Criar token. Marque `mcp:read` e `mcp:write`
(ler e agir no CRM), `role:admin` (tratar o token como administrador) e as duas
permissões de configuração: `config:read` (ler a configuração do agente de IA)
e `config:write` (editar, testar e publicar o agente de IA). Troque o token no
aplicativo e, na mesma tela, clique em Revogar na linha do token antigo.

Enquanto o aplicativo usar o token antigo, essas chamadas respondem "Token
missing required scope", com o nome da permissão que falta. O token antigo
segue valendo para todo o resto.

Quem conectou o ChatGPT ou o Claude pelo botão de autorização continua lendo e
operando o CRM por ali; ler as instruções do assistente e editá-lo são feitos
com o token.

Quem não lê nem edita o assistente por fora do CRM não precisa fazer nada.
