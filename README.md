# DiskSnoop

[🇧🇷 Português (BR)](README.md) | [🇺🇸 English](README.en.md)

Aplicativo para Windows que mostra o que está ocupando espaço no SSD ou HD e permite revisar os itens antes de qualquer exclusão definitiva.

[Download](#download) · [Como usar](#como-usar-o-disksnoop) · [Recursos](#recursos) · [Segurança](#segurança) · [Atalhos](#atalhos-de-teclado) · [Atualizações](#atualizações) · [Limites](#limites-conhecidos) · [Desenvolvimento](#desenvolvimento) · [Contribuir](#como-contribuir)

## Demonstração em 15 segundos

[![Prévia animada do DiskSnoop 1.13 mostrando a tela de Pastas Grandes](docs/media/disksnoop-1.13-preview.webp)](docs/media/disksnoop-1.13.mp4)

**[▶ Assistir ao vídeo completo em Full HD (MP4)](docs/media/disksnoop-1.13.mp4)**

Uma apresentação rápida da tela de **Pastas Grandes** e da navegação pelo conteúdo das pastas. A prévia acima é animada; clique para abrir o vídeo original de 15 segundos.

## Download

Requer Windows 10 ou superior (x64).

Abra a [release mais recente](https://github.com/Fish7w7/DiskSnoop/releases/latest) e procure os executáveis em **Assets**. As versões anteriores estão no [GitHub Releases](https://github.com/Fish7w7/DiskSnoop/releases).

* **Setup** — opção recomendada. Baixe e execute o arquivo `DiskSnoop-Setup-…-x64.exe`. O instalador configura o aplicativo para o usuário atual e cria atalhos na Área de Trabalho e no menu Iniciar.
* **Portable** — baixe o arquivo `DiskSnoop-Portable-…-x64.exe` e execute-o diretamente, sem instalação.

> [!NOTE]
> Os executáveis não têm assinatura de código. O Windows pode exibir um aviso de aplicativo ou fornecedor desconhecido ao abrir o Setup ou o Portable. Confirme que o arquivo veio do GitHub Releases oficial do DiskSnoop e compare o SHA-256 com o `SHA256SUMS.txt` da release. O processo previsto para a assinatura está em [docs/ASSINATURA-DIGITAL.md](docs/ASSINATURA-DIGITAL.md).

## Como usar o DiskSnoop

> [!IMPORTANT]
> A análise não exclui arquivos automaticamente. Um item listado pode continuar sendo necessário para o Windows, um aplicativo ou um projeto. Confira a origem e o motivo da detecção antes de movê-lo.

1. **Abra o aplicativo.** Baixe e execute o Setup ou o Portable conforme as instruções de [download](#download).
2. **Escolha o idioma.** Use o seletor com ícone de globo no canto superior direito da tela de boas-vindas para escolher **Português (BR)** ou **English** antes do primeiro scan.
3. **Escolha o que analisar.** Na tela de boas-vindas, clique em **Começar análise** (**Start analysis** em inglês). Na **Visão Geral**, use **Novo scan** ou `Ctrl+N` para voltar à seleção de discos. Para limitar a próxima análise a pastas específicas, antes de abrir a seleção de discos vá a **Configurações → Escopo do scan** e use **Adicionar pasta** em **Pastas incluídas**. Se houver inclusões, o scan exige que pelo menos uma delas pertença ao disco escolhido.
4. **Inicie a análise.** Em **Escolha um disco**, clique em **Analisar C:** ou no botão equivalente do disco desejado. Acompanhe os contadores e a estimativa de tempo restante. Use **Pausar**, **Retomar** ou **Cancelar** conforme necessário.
5. **Leia o resultado.** Na **Visão Geral**, veja a duração, a contagem de arquivos e o espaço estimado para revisão. Em **Itens sem acesso**, confira os caminhos que ficaram de fora e o motivo informado pelo Windows. Se precisar, use **Tentar novamente como administrador** para uma rechecagem somente leitura, sujeita à confirmação do UAC.
6. **Investigue os maiores itens.** Em **Pastas Grandes**, expanda os ramos pelas setas e selecione uma linha para ver os detalhes. Use **Ver conteúdo** para navegar pelas subpastas. Em **Arquivos Grandes**, selecione um arquivo para conferir o tamanho e o caminho.
7. **Revise candidatos e duplicados.** Em **Candidatos** e **Sobras de Apps**, leia o caminho e o motivo da detecção. Em **Duplicados**, compare as cópias e escolha qual caminho deve ser mantido. **Hash confirmado** indica conteúdo idêntico entre as cópias verificadas. **Possível duplicado** indica correspondência por nome e tamanho.
8. **Mova apenas itens revisados para a quarentena.** Use **Mover para quarentena** quando a ação estiver disponível no painel de detalhes. Em **Candidatos**, você também pode marcar vários itens elegíveis e usar **Mover selecionados**. Use uma quarentena no mesmo disco para mover pastas.
9. **Restaure se precisar.** Abra **Quarentena → Ativos**, selecione o item e clique em **Restaurar**. O DiskSnoop usa o caminho original registrado e bloqueia a restauração se já houver um item nesse local.
10. **Confirme antes de excluir definitivamente.** Em **Quarentena → Ativos**, confira o caminho original, clique em **Excluir permanentemente**, digite a palavra solicitada e confirme também no diálogo nativo do Windows. Depois da exclusão, o DiskSnoop não consegue recuperar o item.

## Novidades da versão 1.16.0

Performance & Native Engine Update: scans mais rápidos, com as mesmas regras de limpeza e a mesma quarentena.

* O scan usa um **motor nativo** em Rust, somente leitura, em discos NTFS. Nas medições, ficou de 1,7 a 7,6 vezes mais rápido que o motor anterior, com relatórios iguais ([medições](docs/benchmarks/2026-12-18-motor-nativo.md)). Ele usa um pouco mais de memória.
* Se o motor nativo não puder ser usado ou falhar, o scan é feito do início com o motor de compatibilidade. A escolha fica em **Configurações → Análise**.
* O relatório mostra o **espaço ocupado no disco**, que considera compactação, arquivos esparsos e arquivos só na nuvem.
* O aplicativo abre mais rápido, e a tela de progresso usa menos CPU e GPU.

Detalhes técnicos: [docs/MOTOR-NATIVO.md](docs/MOTOR-NATIVO.md).

## Novidades da versão 1.15.0

Foundation Update: dados mais seguros e medições mais exatas, sem recursos novos de limpeza e sem mudança visual.

* Configurações, histórico, relatórios e quarentena são gravados de forma atômica. Uma queda de energia no meio de uma gravação deixa a versão anterior ou a nova, nunca um arquivo pela metade.
* Cada relatório de scan fica num arquivo compactado próprio. O histórico abre lendo só o índice, mesmo com muitos relatórios grandes.
* Hard links deixam de inflar o total do scan. O relatório mostra também os **bytes únicos** e os bytes contados mais de uma vez, que não são espaço liberável.
* Em inglês, nomes de arquivos, pastas e caminhos não são mais traduzidos por engano. Números e datas seguem o idioma escolhido.
* Configurações, Histórico e Atualização atualizam só o que muda na tela, mantendo o foco e a rolagem.
* A 1.15.0 lê os dados das versões 1.10.0 a 1.14.1, e voltar para a 1.14.1 continua seguro (veja [Dados locais e log de auditoria](#dados-locais-e-log-de-auditoria)).

Detalhes técnicos: [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Novidades da versão 1.14.1

Versão de segurança e estabilidade, sem recursos novos.

* Pastas sincronizadas com a nuvem (OneDrive, Dropbox, Google Drive e outras) ficam protegidas, porque mover um item delas para a quarentena também o apagaria da nuvem. Quando o DiskSnoop não consegue confirmar quais pastas são sincronizadas, mover para a quarentena e a verificação de duplicados por hash ficam bloqueados. Um aviso explica o motivo e oferece **Repetir detecção**, sem reiniciar o aplicativo.
* As atualizações baixadas pelo aplicativo são conferidas com o `SHA256SUMS.txt` da release antes de serem salvas e novamente antes de serem abertas.
* Uma restauração, movimentação entre discos ou exclusão permanente interrompida (por queda de energia, por exemplo) é reconhecida no início seguinte. O DiskSnoop conclui a operação quando consegue comprovar que o arquivo é o mesmo; caso contrário, o item fica bloqueado para revisão.
* Apenas uma janela do DiskSnoop fica aberta: abrir o aplicativo de novo traz a janela existente para a frente.
* **Abrir** em um arquivo mostra o arquivo no Explorador em vez de executá-lo.

## Novidades da versão 1.14.0

* Escolha o idioma na tela de boas-vindas ou nas Configurações. O DiskSnoop usa um idioma compatível do sistema na primeira execução e lembra sua escolha.
* A detecção contextual explica por que um item apareceu, onde a evidência foi encontrada e o impacto de mover o item.
* A quarentena revalida os itens antes de mover, verifica o destino ao restaurar e pede confirmação nativa para excluir definitivamente. A simulação e o Histórico distinguem os tamanhos estimados da variação medida de espaço livre.

---

## O que ele faz

O DiskSnoop analisa seus discos, classifica pastas e arquivos por tamanho, explica por que cada item apareceu e move candidatos para a **quarentena** antes da remoção definitiva.

Nenhum arquivo encontrado durante a análise é excluído automaticamente.

## Recursos

### ✨ Interface e aparência

Cinco temas disponíveis: Claro, Escuro, Papel, Grafite e Sistema.

A cor de destaque pode ser escolhida separadamente do tema, entre opções prontas ou uma cor personalizada.

As telas de Pastas Grandes, Arquivos Grandes, Candidatos, Duplicados e Sobras de Apps exibem detalhes em um painel sobreposto, sem tirar o usuário da lista principal.

### 🔍 Análise de disco

O scanner funciona em um processo separado e permite acompanhar o progresso, pausar ou cancelar a análise.

Durante o scan, uma estimativa baseada na velocidade recente ajuda a indicar o tempo restante sem tratar o valor como uma previsão exata.

Os resultados incluem:

* ranking das maiores pastas;
* lista de arquivos grandes;
* duração da análise;
* quantidade de itens encontrados;
* arquivos e pastas que não puderam ser acessados.

Na Visão Geral, esses caminhos são apresentados individualmente com o motivo informado pelo Windows. Uma rechecagem opcional como administrador pode tentar apenas ler e medir os itens novamente.

Quando os cmdlets de Storage do Windows oferecem dados, a Visão Geral também mostra um indicador complementar da saúde do disco. Ausência de suporte é exibida como indisponível, nunca como saudável por padrão.

### 🧹 Limpeza inteligente

O DiskSnoop cruza caminho, estrutura, formato e evidências de projeto ou instalação. `dist` e `build` em projetos legítimos continuam sujeitos a revisão. Um manifesto dentro de `node_modules` pertence ao contexto de uma dependência instalada, e a presença de um lockfile no projeto não garante recuperar dependências privadas, locais, workspaces ou patches. Componentes de runtimes, extensões, ambientes virtuais, instalações e distribuições gerenciadas pelo npm, npx, Corepack, pnpm, Yarn ou Bun ficam protegidos. Pastas que os contêm também são bloqueadas para movimentação integral.

| Risco | Como interpretar |
| --- | --- |
| Baixo risco | Há evidências de que o conteúdo pode ser recriado. Revise antes de mover. |
| Revisão recomendada | Confirme a finalidade, o impacto e como recuperar o conteúdo. |
| Alto risco | A finalidade ou a recuperação é incerta. O item fica disponível para revisão manual. |
| Protegido | Há sinais de dependência ativa, conteúdo protegido ou uma verificação incompleta. A movimentação fica bloqueada. |

Categoria, risco e confiança aparecem separadamente. O painel e o resumo para IA identificam onde cada evidência foi observada. Por exemplo, `History` e `Preferences` no perfil vizinho ajudam a identificar um cache Chromium. Caches convencionais com estrutura verificada podem receber baixo risco e recomendação de fechar o aplicativo. Shaders, dados offline, downloads de runtimes e caches de mídia ainda exigem cautela. Perfis inteiros com dados persistentes ficam protegidos.

A verificação reconhece `Cache_Data` com o diário e o snapshot esperados em `No_Vary_Search`, além de estruturas de `Code Cache` em perfis Chromium, Electron, CEF e WebView2. Conteúdo adicional sem finalidade confirmada mantém a revisão. `Shared Dictionary/cache` fica protegido por pertencer ao mesmo armazenamento que o banco de metadados no diretório pai. Use os controles do navegador para limpar esses dados.

A simulação distingue o tamanho lógico dos candidatos, o potencialmente recuperável e a seleção para quarentena. Caminhos equivalentes e pastas sobrepostas contam uma só vez. Mover no mesmo volume mantém os dados no disco. O Histórico separa o tamanho lógico excluído da variação de espaço livre medida, que pode refletir outras atividades no disco. Links simbólicos e junctions não são seguidos, e arquivos com múltiplos hard links ficam fora dos totais elegíveis. Compressão e alocação física podem afetar o espaço efetivamente recuperado.

**Medição dos hard links (a partir da 1.15).** O mesmo arquivo pode aparecer em vários caminhos (hard links, comuns em `C:\Windows\WinSxS`). O relatório do scan mostra três números: o **tamanho lógico** (a soma de todos os caminhos, como antes), os **bytes únicos** (cada arquivo uma vez) e os bytes **contados mais de uma vez**. Esses últimos **não são espaço liberável**: apagar um dos caminhos não libera nada enquanto existir outro. O espaço alocado no disco não é medido (fica para o motor nativo). Os arquivos são identificados pelo volume e pelo número do arquivo, com precisão total, só em volumes NTFS; em outros sistemas de arquivos, ou quando a identificação falha, cada caminho conta separadamente. Se a identificação ficar incompleta, o valor aparece como **Bytes únicos (parcial)**, com a quantidade de caminhos que contaram sem identificação, porque pode estar acima do real. Nas pastas, os bytes de um arquivo com vários caminhos ficam com o **menor caminho** (ordem alfabética, sem diferenciar maiúsculas; em empate, pelo caminho como escrito) dentro do que foi analisado; as outras pastas mostram o tamanho lógico normalmente, e o tamanho único fica no relatório. Relatórios anteriores à 1.15 continuam com os números que tinham (medição v1) e a comparação entre scans avisa quando os métodos diferem. A medição não muda nenhuma proteção: arquivos com mais de um hard link continuam bloqueados para mover.

Arquivos duplicados são agrupados por nome e tamanho. Quando a verificação por hash está ativa, o DiskSnoop usa SHA-256 para confirmar o conteúdo dos arquivos que consegue ler.

A busca por sobras de aplicativos analisa pastas comuns do Windows com uma abordagem conservadora.

O resumo para avaliação por IA pode incluir evidências, risco, confiança e impacto. A importação continua aceitando `ID | APAGAR`, `ID | MANTER` e `ID | REVISAR` para IDs conhecidos do relatório. Cada novo scan emite IDs próprios, e respostas conflitantes para o mesmo ID são ignoradas. As recomendações ajudam a filtrar e selecionar itens elegíveis. A movimentação exige uma ação do usuário e a importação funciona sem conexão com um serviço de IA.

Essas heurísticas não confirmam se um arquivo está em uso, se uma versão de runtime é obsoleta ou se um build pode ser recriado. Em Downloads, um possível instalador precisa de indícios no nome ou formato. A data de modificação original é preservada. Datas anteriores a 1990 ou significativamente futuras são tratadas como sinais de idade não confiáveis, e o campo de modificação não representa o último uso. Relatórios gerados antes do refinamento das proteções continuam consultáveis. Para mover seus itens ou itens alterados desde a análise, faça um novo scan.

### 🗂️ Quarentena

Os itens selecionados podem ser movidos para uma quarentena antes da exclusão definitiva.

Enquanto estiverem na quarentena, os itens com origem confirmada podem ser restaurados para o local original. A exclusão permanente exige confirmação digitada no app e confirmação em um diálogo nativo do Windows. Itens recuperados sem origem confirmada ficam disponíveis para revisão manual.

Antes de mover, o DiskSnoop confere o relatório atual, a identidade do item no disco e as proteções encontradas no caminho e nos descendentes. Se uma pasta contiver um componente protegido, link ou trecho que não possa ser validado, ela não é movida integralmente. A restauração verifica o destino e mantém itens que já estejam no caminho original.

O registro com a origem é gravado antes da movimentação. Se a operação for interrompida e a conclusão estiver incerta, o item aparece como **Movimentação pendente** para revisão. Uma cópia ainda pode exigir espaço temporário quando a restauração não puder usar um hard link ou quando o arquivo for movido entre volumes. Alterações externas concorrentes podem interromper uma operação, inclusive uma exclusão de pasta já iniciada.

Para pastas grandes, é recomendado manter a quarentena no mesmo disco para evitar cópias demoradas.

### 📋 Histórico e configurações

O histórico registra análises e ações realizadas no aplicativo.

Também é possível carregar resultados anteriores e acompanhar o espaço identificado e liberado ao longo do tempo.

As configurações permitem ajustar:

* aparência;
* limites de tamanho;
* tipos de detecção;
* locais analisados;
* pastas ignoradas;
* localização da quarentena.

### 💬 Ajuda para decidir

Pastas grandes, candidatos, duplicados e sobras de aplicativos permitem copiar um resumo com informações como caminho, tamanho, data, categoria e motivo da detecção.

Isso facilita pesquisar ou pedir ajuda antes de remover um item desconhecido.

O botão de copiar caminho mantém essa ação separada: ele envia para a área de transferência somente o caminho puro do arquivo ou pasta.

Executáveis e bibliotecas compatíveis também podem ter a assinatura digital verificada.

### 🌐 Idiomas

A interface está disponível em português do Brasil e inglês. Sem uma preferência salva, o DiskSnoop usa o idioma principal do sistema quando compatível e recorre ao inglês nos demais casos. A troca pode ser feita pelo seletor na tela de boas-vindas ou em **Configurações → Aparência → Idioma da interface**. A nova escolha é aplicada na hora e salva para as próximas sessões. Só a interface é traduzida: nomes de arquivos e pastas, caminhos, rótulos de unidades, nomes de aplicativos e mensagens do sistema aparecem exatamente como estão no disco, mesmo quando coincidem com textos da interface (por exemplo, uma pasta chamada "Histórico" continua "Histórico" em inglês).

## Atalhos de teclado

* `Ctrl+N` — abrir a seleção de discos para um novo scan a partir da tela principal;
* `/` — focar a busca da tela atual;
* `Esc` — fechar o painel de detalhes ou tirar o foco do campo de texto;
* `↑` e `↓` — navegar pelos itens visíveis;
* `C` — copiar o caminho do item selecionado.

Quando um campo de texto está em foco, `Ctrl+N` continua disponível e `Esc` tira o foco do campo. Os demais atalhos da lista ficam desativados nesse contexto.

## Atualizações

Em **Atualização**, clique em **Verificar agora** para buscar novas versões no GitHub Releases e consultar as notas disponíveis. Você também pode habilitar a verificação ao iniciar.

* **Setup** — o aplicativo pode baixar a atualização automaticamente se essa opção estiver habilitada. Para aplicar a atualização, confirme o reinício no aplicativo.
* **Portable** — o aplicativo pode baixar o novo executável. Feche a versão antiga e execute o novo arquivo manualmente. Você também pode baixá-lo no [GitHub Releases](https://github.com/Fish7w7/DiskSnoop/releases).

O Portable confere o tamanho e o SHA-256 do executável baixado com o `SHA256SUMS.txt` publicado na release antes de salvá-lo, e calcula o SHA-256 de novo antes de abri-lo. Um arquivo que não confere é descartado. O Setup usa o SHA-512 do `latest.yml`, verificado pelo `electron-updater`. Essas verificações confirmam que o arquivo é o mesmo publicado na release, mas não quem o publicou.

## Segurança

* Arquivos e pastas sensíveis do Windows podem aparecer no mapa de uso, mas não entram normalmente como candidatos de limpeza.
* Nenhum item detectado pela análise é excluído automaticamente.
* A exclusão permanente sempre exige uma ação explícita do usuário.
* Itens movidos para a quarentena mantêm as informações necessárias para restauração.
* Ações como mover itens em lote ou excluir permanentemente podem oferecer a criação de um ponto de restauração do Windows quando o recurso estiver disponível.
* Atualizações não são aplicadas durante uma análise ou enquanto ações de quarentena estão em andamento.
* Configurações, histórico e quarentena não são removidos durante atualizações normais do aplicativo.
* Itens em pastas sincronizadas com a nuvem não são movidos para a quarentena nem lidos por completo (hash ou assinatura digital). Mover o item o apagaria da nuvem, e ler um arquivo disponível apenas na nuvem faria o download dele. Se a detecção dessas pastas não estiver disponível, a proteção vale para todo o disco e não pode ser desativada.
* A janela exibe somente as telas do próprio aplicativo. Navegação externa, novas janelas, permissões do navegador e scripts fora do pacote são bloqueados, e cada pedido ao processo principal é validado.
* Restaurações e exclusões interrompidas só são concluídas automaticamente quando o DiskSnoop comprova que o arquivo é o mesmo que foi para a quarentena. Nada é sobrescrito, e nenhuma cópia é removida sem essa verificação.

### Dados locais e log de auditoria

Os dados ficam em `%APPDATA%\DiskSnoop` (ou na pasta indicada por `--user-data-dir`).

* **Gravação:** cada arquivo (`settings.json`, `quarantine.json`, `history.json`, `scan-snapshots.json` e os de estado) é gravado primeiro num arquivo temporário, enviado ao disco com `fsync` e só então troca o anterior. Antes da troca, a versão anterior válida é guardada em `<arquivo>.bak`, **inclusive a da quarentena** (só `window-state.json` não tem cópia). Uma queda deixa o arquivo com o conteúdo antigo ou com o novo, nunca pela metade. O `fsync` reduz, mas não elimina, o risco de perda numa queda de energia, porque discos e controladores podem confirmar gravações que ainda não fizeram.
* **Arquivo ilegível:** uma cópia vai para `Recovery\`. Histórico, snapshots, configurações e estado das atualizações são **restaurados automaticamente** do `.bak`. A quarentena **tem backup, mas não é restaurada automaticamente**: o `.bak` pode não conter a última movimentação e levaria a restaurar ou excluir com informações antigas. Por isso a lista e as operações da quarentena ficam bloqueadas, com aviso, e `quarantine.json`, `quarantine.json.bak` e a cópia em `Recovery\` são preservados para revisão manual.
* **Temporários:** na inicialização, só arquivos com os nomes exatos que o DiskSnoop usa são avaliados. Os que já não têm utilidade são removidos; os ambíguos vão para `Recovery\` e ficam registrados no log. Outros arquivos `.tmp` não são tocados.
* **Registros da quarentena (formato 2, a partir da 1.15):** cada registro guarda o estado num código que não depende do idioma (`state`), além do `status` em português que as versões anteriores leem. Antes da primeira gravação no formato novo, uma cópia íntegra do arquivo anterior é guardada em `Recovery\quarantine.json.pre-v2-<hash>`. Campos desconhecidos são mantidos, e nenhum registro é descartado, nem os inválidos.
* **Voltar para a 1.14.1 e retornar:** a 1.14.1 lê o formato 2, move, restaura e exclui normalmente. De volta à 1.15, cada mudança feita pela versão anterior só é aceita depois de conferida no disco. Um registro que não pode ser comprovado (status desconhecido, mudança impossível ou disco contradizendo o registro) aparece como **Requer revisão**: arquivos e registro ficam como estão, e restaurar ou excluir permanentemente fica bloqueado até que o disco confirme o estado. Esses registros continuam em **Ativos** e não são apagados por **Limpar registros encerrados**.
* **Relatórios dos scans (a partir da 1.15):** cada relatório fica num arquivo compactado, `scans\<id>.json.gz`, e `scans\index.json` lista o que existe. Abrir um relatório lê só o arquivo dele. São mantidos os 20 mais recentes, como antes. Na primeira abertura, os relatórios de `scan-snapshots.json` são copiados para `scans\`; o arquivo antigo não é alterado nem apagado, e os relatórios novos são gravados só em `scans\`. Um relatório danificado não impede os outros: ele aparece como indisponível e é preservado (uma cópia vai para `scans\Recovery\`).
* **Relatórios ao voltar para a 1.14.1:** a 1.14.1 continua abrindo os relatórios feitos antes da 1.15; os criados pela 1.15 aparecem no histórico como **Snapshot ausente**, mas não são perdidos. Os scans feitos na 1.14.1 são copiados uma única vez ao voltar para a 1.15. A 1.15 nunca altera `scan-snapshots.json`, exceto em **Limpar histórico**: ali ela apaga `scans\` e esvazia `scan-snapshots.json` (como a 1.14.1 faz). O que foi limpo ou descartado pela retenção fica registrado em `scans\removed.json`, à parte do índice, e não é importado de novo. Se a 1.14.1 tiver outro relatório com o mesmo id, o relatório guardado continua abrindo, mas não é usado para conferir itens antes de mover para a quarentena. Um **Limpar histórico** feito na 1.14.1 não alcança `scans\`: esses relatórios deixam de aparecer no histórico, mas os arquivos continuam lá até a retenção ou até uma limpeza feita na 1.15.
* **Log de auditoria (`audit-log.jsonl`):** registra ações da quarentena, recuperações e pontos de restauração. Cada arquivo tem até 5 MB. Ao passar disso, o atual vira `audit-log.1.jsonl`, os anteriores avançam até `audit-log.4.jsonl` e o mais antigo é apagado: no máximo 5 arquivos (cerca de 25 MB), contando o ativo. Uma entrada só é considerada gravada depois do `fsync`. Numa queda, a última entrada pode se perder ou ficar incompleta; as anteriores continuam legíveis.

> [!NOTE]
> O DiskSnoop bloqueia a movimentação de pastas para uma quarentena em outro disco. Arquivos comuns podem ser copiados entre discos, com verificação antes da remoção da origem.

## Limites conhecidos

* Arquivos bloqueados ou sem permissão podem não ser analisados completamente; a rechecagem elevada depende de confirmação no UAC e continua sendo somente leitura. O total de itens sem acesso é exato, mas a lista guarda só os primeiros 500 caminhos, e a rechecagem considera apenas esses.
* Alguns discos USB, virtuais ou controladores específicos não fornecem dados de saúde pelos cmdlets de Storage.
* Links simbólicos e junctions não são seguidos. Um **volume montado dentro de uma pasta** não é lido pelo motor nativo e aparece em **Itens sem acesso**. Para analisá-lo, use a letra dele ou o motor **Compatibilidade**.
* Pastas cujo conteúdo está **só na nuvem** não são abertas, para não provocar download, e também aparecem em **Itens sem acesso**. Arquivos só na nuvem contam no tamanho lógico, mas ocupam zero no disco.
* O **espaço ocupado no disco** só é medido pelo motor nativo. Ele soma os arquivos, cada um uma vez, e não inclui pastas, fluxos alternativos (ADS), a tabela de arquivos do NTFS nem o que não pôde ser lido. Por isso fica abaixo do espaço usado que o Windows mostra.
* Algumas pastas em `ProgramData`, `Program Files` ou `Windows` podem exigir permissão de administrador.
* A detecção de sobras de aplicativos é conservadora e pode mostrar pastas que ainda pertencem a programas instalados.
* Alterações concorrentes no disco podem interromper operações. Se uma exclusão permanente for interrompida no meio, o item fica bloqueado para restauração, e a exclusão pode ser concluída depois com uma nova confirmação. Os totais de exclusão do Histórico só contabilizam operações concluídas.
* Se uma restauração para outro disco for interrompida durante a cópia, o arquivo parcial no destino não é apagado automaticamente, porque não é possível provar que foi criado pelo DiskSnoop. O item continua na quarentena, e a restauração fica recusada até que o arquivo parcial seja removido manualmente.
* Sem a detecção de pastas sincronizadas (por exemplo, quando o PowerShell está bloqueado por política), mover para a quarentena e a verificação de duplicados por hash ficam indisponíveis.
* O motor nativo não tem assinatura de código. Se um antivírus ou uma política do Windows o bloquear, o scan continua com o motor de compatibilidade, mais lento e sem o espaço ocupado no disco.
* A versão portable não consegue substituir automaticamente o executável enquanto ele estiver aberto.
* Algumas mensagens de erro do Windows podem aparecer no idioma original do sistema.

---

## Desenvolvimento

### Rodar localmente

Use o Node.js 22.12 ou superior com npm no Windows. Execute os comandos na raiz do repositório.

```powershell
npm install
npm run dev
```

`npm run dev` e `npm start` geram antes o bundle do renderer (`npm run build`, com esbuild) em `src/renderer/dist/`, que não é versionado.

O motor nativo é opcional no desenvolvimento: sem ele, o scan usa o motor Node. Para compilá-lo, instale o Rust (`x86_64-pc-windows-msvc`) e as ferramentas de build C++ do Visual Studio e rode `npm run build:engine`. O `npm run dist` precisa dele e o compila antes de empacotar.

### Validar

```powershell
npm run check
npm run lint
npm test
npm run test:e2e
npx knip
```

- `npm run check` confere a sintaxe de todos os arquivos JavaScript do app, dos scripts e dos benchmarks.
- `npm run lint` roda o ESLint e falha só com problemas novos. Os problemas que já existiam quando o ESLint entrou ficam registrados em `eslint-baseline.json`. Quem corrige um deles precisa rodar `npm run lint:baseline` na mesma alteração; senão o lint falha, para que o problema não possa voltar. Esse comando só reduz o registro: aceitar um problema novo exige `node scripts/lint.js --update-baseline --allow-new` e uma justificativa revisada.
- `npm test` gera o bundle e roda a suíte com `node --test`.
- `npm run test:e2e` abre o app de verdade com o Playwright, sempre com dados isolados em `tmp/bench/` (nunca os seus). Para testar o executável empacotado, defina `E2E_EXECUTABLE` com o caminho de `release\win-unpacked\DiskSnoop.exe`.
- Benchmarks: veja [`bench/README.md`](bench/README.md).

Os testes cobrem regras críticas de quarentena e a camada de tradução renderizada para evitar textos em Português quando a interface está em Inglês.

O Knip audita arquivos, exports e dependências sem uso. O relatório deve ser revisado manualmente, pois entradas carregadas pelo Electron, pelo HTML ou por ações dinâmicas podem gerar falsos positivos.

Também há regressões para proteção AppX, cache do inventário, Authenticode, tema do primeiro frame, overlays responsivos, scroll e textos copiados para tirar dúvidas.

### Build para Windows

```powershell
npm ci
npm run dist
```

O instalador NSIS, o portable, o `latest.yml` e o `SHA256SUMS.txt` serão gerados em `release/`. O `SHA256SUMS.txt` é calculado sobre os artefatos finais, e o comando falha se algum deles não conferir. O `npm run dist` não publica nada.

Para gerar apenas o portable:

```powershell
npm run dist:portable
```

O instalador é colocado em `%LOCALAPPDATA%\Programs\DiskSnoop` para o usuário atual, sem exigir permissão de administrador.

### Publicar no GitHub Releases

1. Confirme a versão em `package.json`.

2. Rode as validações:

   ```powershell
   npm run check
   npm test
   ```

3. Gere e confira os artefatos:

   ```powershell
   npm run dist
   npm run release:verify
   ```

   O `release:verify` usa a versão do `package.json` e só termina sem erro quando o Setup, o Portable, o `.blockmap`, o `latest.yml` e o `SHA256SUMS.txt` conferem entre si.

4. Crie e envie a tag:

   ```powershell
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

5. Anexe os seguintes arquivos da pasta `release/`:

   * `DiskSnoop-Setup-X.Y.Z-x64.exe`
   * `DiskSnoop-Setup-X.Y.Z-x64.exe.blockmap`
   * `latest.yml`
   * `DiskSnoop-Portable-X.Y.Z-x64.exe`
   * `SHA256SUMS.txt`

   Sem o `SHA256SUMS.txt`, o Portable a partir da 1.14.1 recusa a atualização.

> O `electron-updater` pode atualizar diretamente de uma versão antiga para a mais recente, desde que a release inclua o instalador, o `latest.yml` e o `.blockmap` correspondentes.

## Como contribuir

Para relatar um erro ou sugerir uma melhoria, procure relatos semelhantes e abra uma [Issue](https://github.com/Fish7w7/DiskSnoop/issues). Ao relatar um erro, inclua a versão do DiskSnoop, a versão do Windows e os passos para reproduzi-lo.

Para enviar uma alteração, faça um fork, crie uma branch, rode as verificações pertinentes e abra um [Pull Request](https://github.com/Fish7w7/DiskSnoop/pulls) descrevendo a mudança e como você a validou.
