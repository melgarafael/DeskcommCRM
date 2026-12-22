---
impacto: nada_mudou
secao: corrigido
titulo: Link da reunião e dicas dos lembretes da Agenda passam a sair em inglês
---

Com o seletor do topo em «EN», as mensagens e os lembretes de Configurações › Agenda ainda mostravam em português o link da reunião e as dicas dos lembretes. As frases já passavam por `t()`; faltavam as linhas no catálogo em inglês.

Acrescentadas em `lib/i18n/traducoes/en.json` as sete chaves novas, com a chave copiada do texto de `app/app/settings/tenant/agenda/_client.tsx`, que não mudou:

- `Incluir o link da reunião neste lembrete`
- `Desligado, este aviso sai sem a linha do link e sem a frase de que ele chega pela conversa.`
- `Mensagem do link do Google Meet`
- `Quando o compromisso é marcado`
- `Vazio = a mensagem padrão`
- `Quando o horário muda`
- `Vazio usa a mensagem padrão. Variáveis: {{data}}, {{hora}}, {{dia_da_semana}}, {{quando}}, {{link}}, {{fuso}}.`

Os placeholders `{{data}}`, `{{hora}}`, `{{dia_da_semana}}`, `{{quando}}`, `{{link}}` e `{{fuso}}` ficam iguais aos da chave, porque são nomes que a pessoa digita na mensagem.

Closes #6813.
