---
impacto: nada_mudou
secao: corrigido
titulo: A importação de CSV deixa de perder as etiquetas das linhas repetidas de um contato novo
---

Com a opção «Acrescentar etiquetas aos contatos que já existem» ligada, um contato criado no começo de uma importação de CSV agora recebe as etiquetas das linhas seguintes que repetem o mesmo telefone ou e-mail, também quando essas linhas chegam ao servidor no mesmo lote. Antes, essas etiquetas eram descartadas e, se a linha repetida trouxesse o e-mail de outro contato, a etiqueta ia para esse outro contato. O telefone continua valendo antes do e-mail, a etiqueta repetida não é somada duas vezes e, com a opção desligada, as linhas repetidas continuam sendo puladas. Não há ação para quem opera a VPS.

Contribuição de @samirhvbr (#6221).
