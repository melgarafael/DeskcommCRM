# Conectar uma IA ao CRM

Para quem é dono ou implantador e quer que um assistente de IA (Claude, ChatGPT, Codex, Gemini) leia e opere o CRM. São três coisas: um token, um endereço e a configuração do seu aplicativo de IA.

O CRM tem um servidor MCP embutido. MCP é o padrão que esses aplicativos usam para falar com outros sistemas. Não há nada a instalar no servidor.

## 1. O endereço

`https://SEU_DOMINIO/api/mcp`

Troque `SEU_DOMINIO` pelo endereço em que você abre o CRM no navegador. O transporte é HTTP, e a IA se identifica com o cabeçalho `Authorization: Bearer SEU_TOKEN`.

## 2. Criar o token

Só quem é administrador da organização vê esta tela.

1. No rodapé do menu lateral, clique em **Configurações**. Na seção **Dados e acesso**, abra **API Tokens** (endereço `/app/settings/api-tokens`).
2. Clique em **Criar token**.
3. Em **Nome**, escreva para que ele serve, por exemplo "Claude Code do João".
4. Em **Escopos** há uma fileira de botões, um por permissão. Cada botão traz um código e uma frase, assim: `mcp:read · Agentes de IA podem LER o CRM (MCP)`. Clique nos que a IA vai precisar (tabela abaixo); o botão escolhido fica destacado. É preciso escolher pelo menos um.
5. Se quiser, preencha **Expira em (dias) — opcional**, de 1 a 365. Em branco, o token não vence.
6. Clique em **Criar**. A janela **Token criado** mostra o token, que começa com `dsk_`. **Ele aparece uma única vez.** Use **Copiar para clipboard** e guarde num gerenciador de senhas.

### Que botões escolher

Escolha só o que a IA vai precisar. Dá para começar só com leitura e criar outro token depois. Ache cada botão pelo código, que vem escrito antes da frase.

| O que a IA vai fazer | Botões |
|---|---|
| Só consultar: funis, conversas, fila, números | `mcp:read` |
| Também agir: criar tarefa, atribuir conversa, abrir negócio, mover de etapa | `mcp:read` e `mcp:write`. Os dois: o de agir não inclui o de ler |
| Cadastrar e editar contatos | os dois acima e `contacts:write` |
| Marcar, remarcar, confirmar e cancelar compromisso, registrar comparecimento, agendar e cancelar retorno, apagar tarefa | `mcp:read`, `mcp:write` e `role:ai_operator` |
| Listar os assistentes de IA da empresa | `mcp:read` e `role:admin` |
| Ler as instruções e os turnos de um assistente, as anotações da empresa e a lista de materiais | `mcp:read`, `role:admin` e `config:read` |
| Editar, testar e publicar um assistente, e anotar um aprendizado da empresa | os três acima, `mcp:write` e `config:write` |

As frases dos botões desta tabela, como a tela as escreve:

- `mcp:read`: "Agentes de IA podem LER o CRM (MCP)"
- `mcp:write`: "Agentes de IA podem AGIR no CRM (MCP)"
- `contacts:write`: "Criar e editar contatos"
- `role:ai_operator`: "Tratar o token como operador: junto de AGIR no CRM, marca, remarca, confirma e cancela compromissos na agenda, registra se o cliente compareceu, agenda e cancela retornos, põe o cliente num fluxo de retorno, apaga tarefas e, se a clínica usa Amigo ou Feegow, marca consultas por lá e, no Amigo, cadastra e vincula o paciente (sem o poder de gerente)"
- `role:manager`: "Tratar o token como gerente (necessário p/ criar e atribuir)"
- `role:admin`: "Tratar o token como administrador: as permissões marcadas agem com poder de administrador (junto de AGIR no CRM, configura, busca e pausa a prospecção)"
- `config:read`: "Ler a configuração do agente de IA e dos roteadores de IA (exige papel de administrador)"
- `config:write`: "Editar, testar, PUBLICAR, PAUSAR, DESLIGAR e ARQUIVAR o agente de IA que atende seus clientes, e criar, editar, testar e APAGAR os roteadores de IA que escolhem qual agente responde (exige papel de administrador)"

A frase do botão `role:manager` diz "necessário p/ criar e atribuir", e a tabela acima não o pede para criar tarefa, atribuir conversa nem abrir negócio. Vale a tabela: essas ações são aceitas sem ele. A frase do botão está desatualizada.

Sem botão de papel (`role:…`), o token age como um atendente comum. O `role:admin` dá à IA o poder de um administrador nas permissões escolhidas: use só quando precisar.

### Cuidados com o token

- **Nunca cole o token numa conversa com a IA**, nem em e-mail, grupo ou captura de tela. Quem tem o token age no CRM em seu nome. Digite você mesmo o comando ou edite você mesmo o arquivo de configuração.
- Um token por pessoa e por aplicativo. Assim dá para desligar um sem parar os outros.
- Perdeu, vazou ou a pessoa saiu da equipe: na mesma tela, clique em **Revogar** na linha do token. Ele deixa de funcionar.
- Faltou uma permissão: crie um token novo com o botão que faltou e revogue o antigo.

## 3. Ligar no seu aplicativo de IA

Os comandos abaixo foram conferidos na documentação oficial de cada aplicativo em 21/12/2026 (os endereços estão no fim). Esses aplicativos mudam com frequência: se um comando não funcionar, confira na documentação do seu cliente.

Em todos, `crm` é só o nome que a conexão vai ter no seu aplicativo. Pode ser outro.

### Claude Code

No terminal:

```bash
claude mcp add --transport http crm https://SEU_DOMINIO/api/mcp --header "Authorization: Bearer SEU_TOKEN"
```

Confira com `claude mcp list` ou, dentro do Claude Code, com `/mcp`. Para remover: `claude mcp remove crm`.

Sem `--scope`, a conexão vale só para você, na pasta em que rodou o comando. Para compartilhar com a equipe por um arquivo `.mcp.json` na raiz do projeto, não escreva o token no arquivo. Use uma variável de ambiente, que cada pessoa define no próprio computador:

```json
{
  "mcpServers": {
    "crm": {
      "type": "http",
      "url": "https://SEU_DOMINIO/api/mcp",
      "headers": { "Authorization": "Bearer ${CRM_MCP_TOKEN}" }
    }
  }
}
```

### Codex

No arquivo `~/.codex/config.toml`:

```toml
[mcp_servers.crm]
url = "https://SEU_DOMINIO/api/mcp"
bearer_token_env_var = "CRM_MCP_TOKEN"
```

`bearer_token_env_var` é o **nome** de uma variável de ambiente, não o token. Defina a variável `CRM_MCP_TOKEN` com o token no seu computador, antes de abrir o Codex. Confira com `codex mcp list` ou, dentro do Codex, com `/mcp`.

### Gemini CLI

No terminal:

```bash
gemini mcp add --transport http --header "Authorization: Bearer SEU_TOKEN" crm https://SEU_DOMINIO/api/mcp
```

Por padrão o comando grava na configuração do projeto. Para gravar só para você, acrescente `--scope user`. O mesmo, escrito à mão, vai no arquivo `~/.gemini/settings.json` (vale para você) ou `.gemini/settings.json` (vale para o projeto):

```json
{
  "mcpServers": {
    "crm": {
      "httpUrl": "https://SEU_DOMINIO/api/mcp",
      "headers": { "Authorization": "Bearer SEU_TOKEN" }
    }
  }
}
```

Nos dois casos o token fica escrito no arquivo: não envie o arquivo do projeto para um repositório. Confira com `gemini mcp list` ou `/mcp`. Para remover: `gemini mcp remove crm`.

A página oficial do Gemini CLI avisava, nessa data, que para contas gratuitas e Google One ele foi substituído pelo Antigravity CLI. Nele o comando documentado é:

```bash
agy mcp add --type http -H "Authorization: Bearer SEU_TOKEN" crm https://SEU_DOMINIO/api/mcp
```

Confira com `agy mcp list`. Para remover: `agy mcp remove crm`.

### ChatGPT e Claude (site e aplicativo): sem token, por autorização

O ChatGPT não aceita um token colado. Para ele, e também para o Claude no site e no aplicativo, o CRM tem um caminho por autorização: você informa só o endereço, o aplicativo abre uma tela do CRM e você permite. Só quem administra a empresa consegue permitir, e o CRM precisa estar acessível pela internet, com HTTPS.

**ChatGPT** (pelo site):

1. Abra `https://chatgpt.com/plugins`.
2. Clique no botão de mais e em **Add custom MCP server**.
3. Dê um nome. Em **Connection**, no campo **Server URL**, ponha `https://SEU_DOMINIO/api/mcp`.
4. Na autenticação, escolha **OAuth**.
5. Leia o aviso de risco e marque **I understand and want to continue**.
6. Clique em **Create as a plugin** e instale o plugin criado.
7. Numa conversa, digite `@` e escolha o plugin.

Em contas de empresa, as permissões do espaço de trabalho podem bloquear esta opção: confira na documentação do seu cliente.

**Claude** (site e aplicativo):

1. Abra os conectores (`https://claude.ai/customize/connectors`) e clique em **Add**, depois em **Add custom connector**.
2. Informe um nome e o endereço `https://SEU_DOMINIO/api/mcp`. Clique em **Continue**.
3. Mantenha a forma de entrada marcada como **Detected** e clique em **Add**.
4. Clique em **Connect** e entre no CRM quando ele pedir.

Nos planos Team e Enterprise, quem adiciona o conector é um dono da organização, em **Organization settings > Connectors**; os membros depois clicam em **Connect**.

**A tela do CRM**, nos dois casos, pergunta o que o aplicativo pode fazer:

- **Somente ler**: o aplicativo consulta e não altera nada. Nos assistentes de IA, lê as instruções, as anotações da empresa, a lista de materiais e o registro do que o assistente fez em cada conversa.
- **Ler e alterar**: também cria e altera contatos, negócios, agenda, tarefas e automações, como um administrador, e envia mensagens de WhatsApp aos seus clientes em nome da empresa. Nos assistentes de IA, prepara e testa rascunhos. Escolha só se for isso que você quer.
- **Também gravar a ficha direto e comandar o atendimento**: uma caixa à parte, desmarcada. Sem ela o aplicativo não cadastra contato novo.

Publicar um assistente, voltar a uma versão anterior e anotar um aprendizado da empresa não são feitos pela conexão por autorização. Quem faz é você, na tela Agentes (menu Agente de IA) e na tela Memória (Agente de IA › Ver tudo em IA), ou um aplicativo que se conecta com token (Claude Code, Codex, Gemini CLI), com o token da seção 2. Quando a IA tenta por uma conexão com "Ler e alterar", a resposta diz em qual tela fazer; com "Somente ler", a resposta é "Token missing required scope 'mcp:write'.".

Clique em **Permitir**. A própria tela avisa: a conexão pode ser desligada quando você quiser, na tela API Tokens. Uma conexão parada por 60 dias pede a autorização de novo.

## 4. O primeiro pedido

Com a conexão feita, peça à IA:

> Chame a ferramenta crm_get_guide e me diga o que você consegue fazer aqui com este token.

Ela recebe a lista de roteiros do próprio servidor e o papel do token. Antes de pedir qualquer ação, peça uma leitura, por exemplo "quais funis existem?", e confira a resposta na tela.

## Se não funcionar

- **Erro 401 ou "não autorizado"**: o token foi digitado errado, foi revogado ou venceu. Crie outro.
- **"Token missing required scope"**: faltou escolher um botão em **Escopos**. A mensagem diz o código dele.
- **"Role ... insufficient"**: a ação pede um papel maior. Veja a tabela de botões.
- **A IA diz que não cadastra contato**: falta o botão `contacts:write` (ou, na autorização, a caixa à parte).
- **A IA conectada por autorização diz que não publica o assistente**: com "Ler e alterar" ela prepara e testa o rascunho, e você publica na tela Agentes, pelo botão Publicar; com "Somente ler" ela só lê.

## Fontes dos comandos (conferidas em 21/12/2026)

- Claude Code: `https://code.claude.com/docs/en/mcp`
- Codex: `https://developers.openai.com/codex/mcp`, que redirecionava para `https://learn.chatgpt.com/docs/extend/mcp`
- Gemini CLI: `https://geminicli.com/docs/tools/mcp-server/`
- Antigravity CLI: `https://antigravity.google/docs/mcp/`
- ChatGPT: `https://developers.openai.com/api/docs/guides/custom-mcp-server`
- Claude: `https://claude.com/docs/connectors/custom/remote-mcp`
