---
impacto: capacidade_nova
secao: adicionado
titulo: Ferramentas externas como itens do menu do CRM, por link ou iframe
---

Cada empresa passa a cadastrar até cinco ferramentas externas em Configurações › Empresa › Menu lateral. O item pode abrir o endereço em nova aba ou dentro do CRM, em `/app/ferramenta/<slug>`, na mesma moldura e no mesmo sandbox dos módulos conectados (sem ponte, token ou `postMessage`). A tela avisa que alguns sites bloqueiam enquadramento e oferece abrir em nova aba.

O papel mínimo escolhe quem vê o item no menu e na busca. Ele organiza o menu e não protege o endereço: o link não é segredo, e a tela pede para não cadastrar endereço com senha ou token. A auditoria registra o nome e o domínio da ferramenta, não o endereço inteiro. Sem ferramenta configurada, a navegação continua exatamente igual. Contribuição de @webtecnica, a partir da issue #6197.
