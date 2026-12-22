---
impacto: capacidade_nova
secao: adicionado
titulo: O manual do servidor MCP ganha três roteiros, e há um guia para conectar uma IA
---

A ferramenta `crm_get_guide`, que entrega o manual de operação a um agente de IA ligado pelo MCP, passa a servir mais três roteiros:

- `cadastro-e-agenda`: cadastrar contato, abrir negócio, mover de etapa e marcar compromisso. Diz, antes do primeiro passo, o que o token precisa ter: a permissão de criar contatos é à parte, e marcar compromisso pede papel de gerente ou administrador. Avisa que abrir negócio, mover de etapa e marcar compromisso podem disparar mensagem ao cliente, e explica as recusas, entre elas a de disponibilidade não configurada.
- `retrato-do-funil`: o que dá para medir hoje (negócios por etapa e por situação, previsão, negócios em risco) e o que não dá (conversão entre etapas, tempo por etapa, recorte por período). Nesses casos o agente é orientado a dizer que não consegue medir, em vez de estimar.
- `diagnostico-do-assistente`: o que ler quando o assistente de IA não responde ou o teste falha, e até onde essas leituras chegam. Não ensina a publicar, reverter nem alterar instruções.

O índice que a ferramenta devolve sem argumentos passa de dois para cinco roteiros. Nenhuma ferramenta nova foi criada e nenhuma permissão mudou.

Para a pessoa que vai ligar a IA, o guia de operação ganhou uma referência nova, `conectar-uma-ia.md`: onde criar o token, que permissões escolher para cada uso, o endereço do servidor MCP e a configuração de Claude Code, Codex, Gemini CLI, Antigravity CLI, ChatGPT e Claude, com a fonte oficial e a data de cada comando.

Dois textos desatualizados foram corrigidos: o `llms.txt` público dizia que o servidor MCP era interno, e o guia de implantação por arquivo dizia que a chave de API valia só na porta do MCP.
