---
impacto: nada_mudou
secao: corrigido
titulo: Modelo com imagem no cabeçalho volta a ser criado pela tela no canal oficial da Meta
---

No canal oficial direto (API da Meta), criar pela tela um modelo com imagem no cabeçalho falhava sempre com `#100 Invalid parameter`: o CRM mandava o link da imagem, e a Meta, nesse campo, só aceita o identificador do upload dela. Agora, na hora de criar ou editar, o CRM sobe a imagem para a Meta pelo upload próprio dela e manda esse identificador. O canal de parceiro continua como estava.

Quando a Meta recusa um modelo, a tela passa a mostrar também o motivo que ela deu (por exemplo, o formato do nome), e não só a frase genérica.

Relatado na comunidade (#6177).
