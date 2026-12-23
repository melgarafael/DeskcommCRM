---
impacto: exige_acao
secao: alterado
titulo: Configurar o assistente de IA com token pede a permissão de configuração, pelo MCP e pela API
---

Pelo MCP, ler as instruções e os turnos de um assistente, salvar rascunho,
testar, publicar e voltar a uma versão anterior pedem do token o papel de
administrador e a permissão de configuração: `config:read` para ler e
`config:write` para alterar. Ler e anotar os aprendizados da empresa, listar os
materiais e listar as sugestões de melhoria pedem o mesmo. Cada uma dessas
ferramentas pede o escopo e o papel que a rota da API de mesmo efeito pede, na
mesma ordem (primeiro o escopo, depois o papel), e pede também a permissão de
MCP de sempre (`mcp:read` ou `mcp:write`). Voltar a uma versão anterior não tem
rota própria na API e pede o mesmo que publicar. A lista de assistentes do MCP
(`crm_list_ai_agents`), que traz nome, canal e versões sem o texto das
instruções, pede `mcp:read` e papel de administrador.

O ChatGPT ou o Claude conectado pelo botão de autorização, por um
administrador, lê essas mesmas informações com "Somente ler" e, com "Ler e
alterar", salva rascunho e testa. Publicar, voltar a uma versão anterior e
anotar aprendizado não são feitos por essa conexão. Com "Ler e alterar", a
resposta diz em qual tela a pessoa faz; com "Somente ler", a resposta é
"Token missing required scope 'mcp:write'.". A tela de autorizar diz, em cada opção, o que a conexão alcança
no assistente.

Pela API, listar as versões de um assistente
(`GET /api/v1/ai/agents/{id}/versions`), criar um assistente
(`POST /api/v1/ai/agents`) e criar um rascunho
(`POST /api/v1/ai/agents/{id}/versions`) passam a pedir do token a mesma dupla:
`config:read` e papel de administrador para listar as versões, `config:write` e
papel de administrador para criar. Listar os assistentes
(`GET /api/v1/ai/agents`) segue pedindo `mcp:read` e papel de gerente, e o
texto das instruções de cada assistente (`system_prompt`) vem para o token com
`config:read` e papel de administrador; para os demais tokens o item vem sem
esse campo. Criar token com o escopo `aud:mcp`, que identifica a conexão por
autorização, responde 422.

Quem usa o CRM pela tela, com a própria conta, segue com o papel que já tem. O
assistente que atende os clientes continua lendo e anotando aprendizados como
antes, e `crm_get_guide` informa em `seu_token.configura` o que o token
alcança: ler (`le`), salvar rascunho e testar (`altera`) e publicar, voltar a
uma versão anterior e anotar aprendizado (`publica`).

## Requer atenção

Um aplicativo ou uma integração com token de administrador sem as permissões
de configuração (Claude Code, Codex, uma automação, um sistema que chama a API)
deixa de alcançar, pelo MCP: ler as instruções e os turnos do assistente, salvar
rascunho, testar, publicar e voltar a uma versão anterior, ler e anotar os
aprendizados da empresa, listar os materiais e listar as sugestões de melhoria.
E, pela API: listar as versões, criar assistente e criar rascunho; a lista de
assistentes segue respondendo, sem o texto das instruções. Crie um token novo
para ele. Em Configurações, na seção Dados e acesso, abra API Tokens e clique em
Criar token. Marque `mcp:read` e `mcp:write` (ler e agir no CRM), `role:admin`
(tratar o token como administrador) e as duas permissões de configuração:
`config:read` (ler a configuração do agente de IA) e `config:write` (editar,
testar e publicar o agente de IA). Troque o token no aplicativo e, na mesma
tela, clique em Revogar na linha do token antigo.

Um token de gerente, um token criado sem papel e a chave que a instalação
entrega a um sistema parceiro ao criar uma organização deixam, pelo MCP, de ler os
aprendizados da empresa e de listar os materiais e as sugestões de melhoria; o
token de gerente deixa também de anotar aprendizados. Pela API, o token de
gerente deixa de listar as versões de um assistente, e a lista de assistentes
passa a vir para ele sem o texto das instruções. O caminho é um token de
administrador com as permissões de configuração, criado como acima.

Enquanto o aplicativo usar o token antigo, essas chamadas respondem "Token
missing required scope", com o nome da permissão que falta. O token de gerente
ou sem papel que já tinha `config:read` ou `config:write` recebe "Role 'manager'
insufficient (required: 'admin').", com `agent` no lugar de `manager` no token
sem papel. O token antigo
segue valendo para todo o resto.

Um módulo conectado com a área de agentes de IA deixa de listar as versões de
um assistente pela API, e a lista de assistentes passa a vir para ele sem o
texto das instruções: o token de módulo não leva permissão de configuração nem
papel de administrador.

O ChatGPT ou o Claude conectado pelo botão de autorização continua lendo e
operando o CRM por ali, e ninguém precisa reconectar. Conectado por um
administrador, ele lê as instruções e os turnos do assistente, os aprendizados,
os materiais e as sugestões de melhoria e, com "Ler e alterar", salva rascunho
e testa. Publicar e voltar a uma versão anterior são feitos na tela Agentes
(menu Agente de IA), e anotar aprendizado, na tela Memória (Agente de IA › Ver
tudo em IA); ou por um aplicativo que se conecta com token de administrador e
as permissões de configuração, como o Claude Code, o Codex ou o Gemini CLI.

Quem usa o CRM só pela tela não precisa fazer nada.
