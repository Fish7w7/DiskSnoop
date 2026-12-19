window.diskSnoopLocalChangelog = {
  "1.16.0": {
    "pt-BR": {
      title: "DiskSnoop v1.16.0 — Performance & Native Engine Update",
      sections: [
        {
          title: "Motor nativo",
          items: [
            "O scan usa um motor nativo em Rust, somente leitura, em discos NTFS. Nas medições, o scan ficou de 1,7 a 7,6 vezes mais rápido, com os mesmos resultados. As regras de limpeza e a quarentena não mudaram.",
            "Se o motor nativo falhar, o scan recomeça do início com o motor de compatibilidade, sem misturar resultados. A escolha do motor fica em Configurações, Análise.",
            "O relatório mostra também o espaço ocupado no disco, que considera compactação, arquivos esparsos e arquivos que estão só na nuvem.",
            "Arquivos gerenciados por OneDrive e similares são reconhecidos um a um, ficam protegidos e não são lidos.",
            "Pastas que estão só na nuvem e volumes montados dentro de uma pasta não são lidos e aparecem em Itens sem acesso, com o motivo."
          ]
        },
        {
          title: "Desempenho",
          items: [
            "A lista de discos é obtida em milissegundos, e o aplicativo abre bem mais rápido.",
            "A tela de progresso atualiza só os números, sem redesenhar a janela, e usa menos CPU e GPU."
          ]
        }
      ]
    },
    "en-US": {
      title: "DiskSnoop v1.16.0 — Performance & Native Engine Update",
      sections: [
        {
          title: "Native engine",
          items: [
            "Scans use a native, read-only engine written in Rust on NTFS drives. In our measurements, scans were 1.7 to 7.6 times faster, with the same results. Cleanup rules and quarantine haven't changed.",
            "If the native engine fails, the scan starts again with the compatibility engine, without mixing results. You can choose the engine in Settings, Analysis.",
            "The report also shows the space used on disk, which accounts for compression, sparse files, and files that are only in the cloud.",
            "Files managed by OneDrive and similar services are recognized one by one, stay protected, and aren't read.",
            "Cloud-only folders and volumes mounted inside a folder aren't read and are listed under Inaccessible items, with the reason."
          ]
        },
        {
          title: "Performance",
          items: [
            "The drive list takes milliseconds, and the app opens much faster.",
            "The progress screen updates only the numbers instead of redrawing the window, and uses less CPU and GPU."
          ]
        }
      ]
    }
  },
  "1.15.0": {
    "pt-BR": {
      title: "DiskSnoop v1.15.0 — Foundation Update",
      sections: [
        {
          title: "Dados mais seguros",
          items: [
            "Configurações, histórico, relatórios e registros da quarentena são gravados de forma atômica. Uma queda de energia no meio de uma gravação deixa a versão anterior ou a nova, nunca um arquivo pela metade. Arquivos ilegíveis vão para a pasta Recovery em vez de serem descartados.",
            "Cada relatório de scan fica num arquivo compactado próprio. O histórico abre lendo só o índice, mesmo com muitos relatórios grandes, e um relatório danificado não afeta os outros.",
            "Os registros da quarentena guardam o estado num código que não depende do idioma. Um registro que não pode ser comprovado no disco aparece como Requer revisão, com restaurar e excluir bloqueados.",
            "O log de auditoria passa a ter rotação: até 5 arquivos de 5 MB."
          ]
        },
        {
          title: "Medições e interface",
          items: [
            "Hard links deixam de inflar o total do scan. O relatório mostra também os bytes únicos e os bytes contados mais de uma vez, que não são espaço liberável. Relatórios antigos mantêm os números que tinham.",
            "Em inglês, nomes de arquivos, pastas e caminhos não são mais traduzidos por engano. Números e datas seguem o idioma escolhido.",
            "Configurações, Histórico e Atualização atualizam só o que muda na tela, mantendo o foco e a rolagem. A abertura não espera mais um tempo mínimo."
          ]
        },
        {
          title: "Compatibilidade",
          items: [
            "Os dados das versões 1.10.0 a 1.14.1 são lidos normalmente, e voltar para a 1.14.1 continua seguro. Os relatórios criados pela 1.15.0 aparecem como Snapshot ausente na 1.14.1, mas não se perdem."
          ]
        },
        {
          title: "Limitações conhecidas",
          items: [
            "Um Limpar histórico feito na 1.14.1 não alcança os relatórios guardados pela 1.15.0; eles continuam no disco até uma limpeza feita na 1.15.0.",
            "Em pastas com muitos hard links, como C:\\Windows, o scan usa cerca de 30 MB a mais de memória no pico."
          ]
        }
      ]
    },
    "en-US": {
      title: "DiskSnoop v1.15.0 — Foundation Update",
      sections: [
        {
          title: "Safer data",
          items: [
            "Settings, history, scan reports, and quarantine records are written atomically. A power loss during a write leaves either the previous version or the new one, never a half-written file. Unreadable files are moved to the Recovery folder instead of being discarded.",
            "Each scan report is stored in its own compressed file. History opens by reading only the index, even with many large reports, and a damaged report doesn't affect the others.",
            "Quarantine records store their state as a language-independent code. A record that can't be confirmed on disk shows as Needs review, with restore and delete blocked.",
            "The audit log now rotates: up to 5 files of 5 MB each."
          ]
        },
        {
          title: "Measurements and interface",
          items: [
            "Hard links no longer inflate the scan total. The report also shows unique bytes and the bytes counted more than once, which aren't reclaimable space. Older reports keep their numbers.",
            "In English, file names, folder names, and paths are no longer translated by mistake. Numbers and dates follow the selected language.",
            "Settings, History, and Updates update only what changes on screen, keeping focus and scroll position. Startup no longer waits for a minimum time."
          ]
        },
        {
          title: "Compatibility",
          items: [
            "Data from versions 1.10.0 through 1.14.1 is read as usual, and going back to 1.14.1 is still safe. Reports created by 1.15.0 show as a missing snapshot in 1.14.1, but they aren't lost."
          ]
        },
        {
          title: "Known limitations",
          items: [
            "Clear history in 1.14.1 doesn't reach the reports 1.15.0 stored; they stay on disk until a clear done in 1.15.0.",
            "In folders with many hard links, such as C:\\Windows, the scan uses about 30 MB more memory at peak."
          ]
        }
      ]
    }
  },
  "1.14.1": {
    "pt-BR": {
      title: "DiskSnoop v1.14.1 — Security & Stability",
      sections: [
        {
          title: "Segurança",
          items: [
            "Pastas sincronizadas com a nuvem (OneDrive, Dropbox, Google Drive e outras) ficam protegidas. Mover um item delas para a quarentena também o apagaria da nuvem e dos outros dispositivos. Esses arquivos também não são lidos por completo (hash ou assinatura digital), para não baixar arquivos disponíveis apenas na nuvem.",
            "Quando o DiskSnoop não consegue confirmar quais pastas são sincronizadas, mover para a quarentena e a verificação de duplicados por hash ficam bloqueados. Um aviso explica o motivo e oferece Repetir detecção, sem reiniciar o aplicativo. A proteção não pode ser desativada.",
            "As atualizações baixadas pelo Portable são conferidas com o SHA256SUMS.txt da release antes de serem salvas e novamente antes de serem abertas. Essas verificações garantem a integridade do arquivo, não quem o publicou.",
            "A janela exibe somente as telas do próprio aplicativo. Navegação externa, novas janelas, permissões do navegador e scripts fora do pacote são bloqueados, e cada pedido ao processo principal é validado.",
            "Abrir em um arquivo mostra o arquivo no Explorador em vez de executá-lo."
          ]
        },
        {
          title: "Correções",
          items: [
            "Uma restauração, movimentação entre discos ou exclusão permanente interrompida é reconhecida no início seguinte. O DiskSnoop conclui a operação só quando comprova que o arquivo é o mesmo; caso contrário, o item fica bloqueado para revisão. Nada é sobrescrito.",
            "Apenas uma janela do DiskSnoop fica aberta. No Portable, abrir o executável de novo deixou de danificar a cópia que já estava em uso.",
            "Um download de atualização concluído podia sumir e exigir um novo download. Cancelar um scan logo no início deixou de ser ignorado."
          ]
        },
        {
          title: "Limitações conhecidas",
          items: [
            "Sem a detecção de pastas sincronizadas, mover para a quarentena e a verificação de duplicados por hash ficam indisponíveis.",
            "Downloads de atualização feitos pela 1.14.0 não são abertos pela 1.14.1, porque não foram verificados. Baixe a atualização de novo."
          ]
        }
      ]
    },
    "en-US": {
      title: "DiskSnoop v1.14.1 — Security & Stability",
      sections: [
        {
          title: "Security",
          items: [
            "Cloud-synced folders (OneDrive, Dropbox, Google Drive, and others) are protected. Moving an item out of one to the quarantine would also delete it from the cloud and your other devices. These files are also never read in full (hash or digital signature), so cloud-only files aren't downloaded.",
            "When DiskSnoop can't confirm which folders are synced, moving to the quarantine and hash verification of duplicates are blocked. A notice explains why and offers Retry detection without restarting the app. The protection cannot be turned off.",
            "Updates downloaded by the portable build are checked against the release's SHA256SUMS.txt before they are saved and again before they are opened. These checks confirm the file's integrity, not who published it.",
            "The window only shows the app's own screens. External navigation, new windows, browser permissions, and scripts from outside the package are blocked, and every request to the main process is validated.",
            "Open on a file shows it in File Explorer instead of running it."
          ]
        },
        {
          title: "Fixed",
          items: [
            "A restore, a move between drives, or a permanent deletion that was interrupted is recognized on the next start. DiskSnoop completes it only when it can prove the file is the same one; otherwise, the item stays blocked for review. Nothing is overwritten.",
            "Only one DiskSnoop window stays open. In the portable build, launching the executable again no longer damages the copy that is already running.",
            "A completed update download could disappear and require downloading again. Canceling a scan right as it starts is no longer ignored."
          ]
        },
        {
          title: "Known limitations",
          items: [
            "Without detection of synced folders, moving to the quarantine and hash verification of duplicates are unavailable.",
            "Update downloads made by 1.14.0 aren't opened by 1.14.1 because they weren't verified. Download the update again."
          ]
        }
      ]
    }
  },
  "1.14.0": {
    "pt-BR": {
      title: "DiskSnoop v1.14.0 — Smarter & Safer Cleanup",
      sections: [
        {
          title: "Novidades",
          items: [
            "Escolha Português (BR) ou English na tela de boas-vindas ou nas Configurações. Na primeira execução, o DiskSnoop usa um idioma compatível do sistema ou inglês. A preferência é salva e vale para toda a interface.",
            "O painel de candidatos mostra categoria, risco e confiança separadamente. Veja onde cada evidência foi encontrada, o possível impacto da remoção e o que conferir antes de mover."
          ]
        },
        {
          title: "Melhorias",
          items: [
            "O scanner cruza caminhos, estruturas, manifestos e evidências de instalação para identificar caches e possíveis instaladores. O reconhecimento inclui perfis Chromium, Electron, CEF e WebView2. Caches de shaders, downloads de componentes e caches de conteúdo misto continuam sujeitos a revisão.",
            "A simulação distingue tamanho lógico, espaço potencialmente recuperável e seleção para quarentena. O Histórico mostra separadamente a variação medida de espaço livre. Mover no mesmo volume mantém os dados no disco.",
            "O seletor de idioma e os diálogos de confirmação podem ser usados com o teclado, incluindo Escape para fechar ou cancelar."
          ]
        },
        {
          title: "Correções",
          items: [
            "Diretórios internos de dependências instaladas deixam de ser confundidos com builds de projetos. Datas de modificação artificiais deixam de servir como indício de desuso, e possíveis instaladores exigem evidências no nome ou formato.",
            "Caminhos equivalentes e candidatos sobrepostos contam uma vez nos totais. Quando há pastas incluídas no escopo, o scan exige que pelo menos uma pertença ao disco escolhido."
          ]
        },
        {
          title: "Segurança",
          items: [
            "Antes de mover, o DiskSnoop confere o relatório do scan, a identidade do item e as proteções do caminho e de seu conteúdo. Runtimes, extensões, plugins instalados, dependências e componentes de gerenciadores de pacotes ficam protegidos, inclusive contra a movimentação pelo diretório pai. Shared Dictionary fica protegido porque seus metadados e arquivos precisam permanecer juntos.",
            "A restauração verifica se o destino já está ocupado. A exclusão definitiva exige confirmação digitada e confirmação em um diálogo nativo do Windows. Movimentações pendentes e registros de origem incerta ficam disponíveis para revisão.",
            "A referência para avaliações externas por IA associa IDs ao scan. Respostas conflitantes são ignoradas e as recomendações funcionam somente para selecionar itens elegíveis para revisão."
          ]
        },
        {
          title: "Limitações conhecidas",
          items: [
            "A detecção usa heurísticas. Confira a finalidade e a possibilidade de recuperação antes de mover itens, inclusive os de baixo risco. Relatórios antigos continuam consultáveis e exigem um novo scan para movimentar itens.",
            "Alterações concorrentes no sistema de arquivos podem interromper operações. Uma exclusão recursiva interrompida pode ficar parcial. Pastas só podem ser movidas para uma quarentena no mesmo volume."
          ]
        }
      ]
    },
    "en-US": {
      title: "DiskSnoop v1.14.0 — Smarter & Safer Cleanup",
      sections: [
        {
          title: "Added",
          items: [
            "Choose Português (BR) or English from the welcome screen or Settings. On first launch, DiskSnoop uses a supported system language or defaults to English. Your choice is saved and applies to the entire interface.",
            "Candidate details show category, risk, and confidence separately. See where each piece of evidence was found, what removal may affect, and what to check before moving an item."
          ]
        },
        {
          title: "Improved",
          items: [
            "The scanner combines paths, directory layouts, manifests, and installation evidence to identify caches and possible installers. It recognizes Chromium, Electron, CEF, and WebView2 profiles. Shader caches, component downloads, and mixed caches still warrant review.",
            "The cleanup simulation distinguishes logical size, potentially reclaimable space, and items selected for quarantine. History shows measured free-space changes separately. Moving an item into quarantine on the same volume keeps the data on that drive.",
            "Use the keyboard to operate the language selector and confirmation dialogs, including Escape to dismiss or cancel."
          ]
        },
        {
          title: "Fixed",
          items: [
            "Internal directories of installed dependencies are no longer mistaken for project builds. Artificial modification dates are no longer treated as signs of disuse, and possible installers require evidence in their name or format.",
            "Equivalent paths and overlapping candidates are counted once in totals. When the scan scope includes specific folders, at least one must belong to the selected drive."
          ]
        },
        {
          title: "Security",
          items: [
            "Before moving an item, DiskSnoop verifies the scan report, the item's identity, and protections for its path and contents. Runtimes, extensions, installed plugins, dependencies, and package manager components are protected, including against moves of their parent folders. Shared Dictionary stays protected because its files and metadata belong together.",
            "Restore checks whether the destination is occupied. Permanent deletion requires typed confirmation and confirmation in a native Windows dialog. Pending moves and records with an uncertain origin remain available for review.",
            "External AI reviews use IDs tied to the scan. Conflicting responses are ignored, and recommendations help select eligible items for review."
          ]
        },
        {
          title: "Known limitations",
          items: [
            "Detection uses heuristics. Check what an item is for and whether you can recover it before moving it, including items marked low risk. Older reports remain readable and require a fresh scan before items can be moved.",
            "Concurrent file system changes can interrupt operations. An interrupted recursive deletion may be partial. Folders can only be moved into quarantine on the same volume."
          ]
        }
      ]
    }
  },
  "1.13.0": {
    "pt-BR": {
      title: "DiskSnoop 1.13.0",
      sections: [
        {
          title: "Interface",
          items: [
            "O lembrete de confirmação antes de reiniciar voltou a aparecer ao lado da opção de baixar atualizações automaticamente."
          ]
        },
        {
          title: "Scan e produtividade",
          items: [
            "O progresso do scan agora estima o tempo restante usando a velocidade observada nos últimos segundos.",
            "Painéis de detalhes agora permitem copiar somente o caminho do item com um clique.",
            "Atalhos de teclado permitem iniciar outro scan, focar a busca, fechar detalhes, navegar pelas listas e copiar o caminho selecionado."
          ]
        },
        {
          title: "Diagnóstico do disco",
          items: [
            "A Visão Geral agora mostra a saúde informada pelo disco físico e mantém o estado como indisponível quando o hardware não fornece dados.",
            "Itens sem acesso agora exibem caminho e motivo e podem ser medidos novamente, em lote, por um processo elevado somente leitura."
          ]
        }
      ]
    },
    "en-US": {
      title: "DiskSnoop 1.13.0",
      sections: [
        {
          title: "Interface",
          items: [
            "The restart confirmation reminder is displayed beside the automatic update download option again."
          ]
        },
        {
          title: "Scanning and productivity",
          items: [
            "Scan progress now estimates remaining time from the speed observed during the latest seconds.",
            "Detail panels can now copy only the item's path with one click.",
            "Keyboard shortcuts can start another scan, focus search, close details, navigate lists, and copy the selected path."
          ]
        },
        {
          title: "Drive diagnostics",
          items: [
            "Overview now shows the health reported by the physical drive and keeps the state unavailable when hardware data is missing.",
            "Inaccessible items now show their path and reason and can be measured again in batch by a read-only elevated process."
          ]
        }
      ]
    }
  }
};
