---
impacto: nada_mudou
secao: corrigido
titulo: Trocar o modelo padrão da IA ou a voz do agente não apaga mais as outras configurações da empresa
---

Ao salvar o modelo padrão da IA ou a voz do agente, o sistema lê as configurações da empresa e grava de volta só o que mudou. Se essa leitura falhasse (uma queda rápida do banco, por exemplo), o sistema seguia como se a empresa não tivesse configuração nenhuma e gravava por cima, apagando a marca própria, a política de verificação em duas etapas e o resto. Agora, quando a leitura falha, nada é gravado e a tela mostra que não conseguiu ler a configuração, para tentar de novo. Não há ação para quem opera a VPS.
