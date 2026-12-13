# Roadmap técnico do DiskSnoop

> Documento vivo. A versão oficial publicada continua sendo a **1.14.0** até a aprovação explícita do mantenedor.
> Benchmarks e evidências ficam em [`docs/benchmarks/`](benchmarks/). Estimativas e hipóteses aparecem sempre marcadas como tal.

## Visão

O DiskSnoop deve evoluir para um **analisador inteligente de armazenamento**: mostrar onde está o espaço, o que mudou e o que pode ser removido com segurança, explicando o motivo de cada recomendação. Não deve virar mais um software de limpeza de disco.

## Objetivos fundamentais

1. Segurança e integridade dos arquivos.
2. Baixo consumo de RAM e CPU.
3. Velocidade e precisão da varredura.
4. Interface moderna, responsiva e consistente.
5. Transparência nas recomendações de limpeza.
6. Privacidade dos dados do usuário.
7. Facilidade de manutenção e evolução.

## Decisões e exigências permanentes

Estas regras valem para todas as versões e só mudam com aprovação explícita.

| # | Decisão |
|---|---|
| D1 | A **quarentena própria** é uma característica fundamental. A Lixeira do Windows poderá ser oferecida no futuro apenas como alternativa opcional, sem perder rastreabilidade nem segurança. |
| D2 | **Postura conservadora:** quando não for possível identificar com segurança a natureza de um arquivo ou diretório (pasta sincronizada, placeholder de nuvem, inventário de aplicativos, link), o item é tratado como protegido. A detecção de pastas sincronizadas **não depende só do registro do Windows**. |
| D3 | O motor nativo em Rust será **exclusivamente de leitura**. Mover, excluir e restaurar arquivos continua sob a arquitetura de segurança existente, em JavaScript no processo principal. |
| D4 | A adoção do motor Rust considera **velocidade, CPU, RAM, precisão, estabilidade e complexidade de manutenção em conjunto**. Nenhum ganho isolado (por exemplo, 3×) é requisito absoluto. |
| D5 | O checksum das atualizações é **verificação de integridade**, não garantia de autenticidade. A **assinatura digital** dos executáveis continua como objetivo. |
| D6 | **Nenhuma exclusão automática** de itens em quarentena fica habilitada por padrão. |
| D7 | A **compatibilidade com registros antigos da quarentena é obrigatória** e permanente. A leitura de formatos antigos nunca é removida. |
| D8 | Operações críticas (mover, restaurar, excluir, gravar registros, migrar dados, baixar atualizações) exigem **testes de recuperação após interrupção inesperada**. |
| D9 | A migração para lit-html é **incremental**, sem reescrever o projeto e sem mudar a identidade visual. As correções de segurança do Electron **não dependem** dela. |

## Legenda de status

| Status | Significado |
|---|---|
| ⚪ Planejado | Escopo definido; nada implementado. |
| 🟡 Em desenvolvimento | Implementação em andamento. |
| 🔵 Implementado | Código e testes automatizados concluídos; validação manual pendente. |
| 🟢 Validado | Testes automatizados, execução real e checklist manual aprovados pelo mantenedor. |
| 🚀 Publicado | Versão oficial lançada (tag e release). |

## Visão geral

| Versão | Tema | Status | Depende de |
|---|---|---|---|
| 1.14.1 | Security & Stability | 🔵 Implementado e validado tecnicamente (checklist manual pendente) | — |
| 1.15.0 | Foundation Update | ⚪ Planejado | 1.14.1 |
| 1.16.0 | Performance Update (+ decisão sobre o motor nativo) | ⚪ Planejado | 1.15.0 |
| 1.17.0 | Intelligent Cleanup | ⚪ Planejado | 1.15.0, 1.16.0 |
| 1.18.0 | Native Engine (se aprovado na 1.16) | ⚪ Planejado | 1.16.0, assinatura digital |
| 1.19.0 | Storage Explorer | ⚪ Planejado | 1.15.0, 1.18.0 (ou motor Node) |
| 2.0.0 | Consolidação | ⚪ Planejado | todas |

**Ordem aprovada:** Native Engine (1.18) antes de Storage Explorer (1.19). O tamanho alocado, os hard links por FileId e a detecção de placeholders de nuvem vêm do motor nativo. Com essa ordem, o método de medição não muda de novo depois que o Explorer sair.

```
1.14.1 ─► 1.15 ─► 1.16 (decisão sobre o nativo) ─► 1.17 ─► 1.18 (se aprovado) ─► 1.19 ─► 2.0
```

## Classificação das evidências

Resumo de [`benchmarks/2026-12-13-exploratorio.md`](benchmarks/2026-12-13-exploratorio.md).

| Tipo | Itens |
|---|---|
| **Problemas confirmados** | IDs de duplicados colidem. Hard links contados várias vezes (9,8 GB a mais em `C:\Windows`). Arquivos só na nuvem contados como ocupados. Tradução indevida de dados do usuário. Custo de 74–103 ms a cada 1.000 textos na tradução renderizada. Scanner a 3,5–5 mil entradas/s. Ausência de trava de instância, de CSP e de verificação de integridade. `path:open` sem restrição. |
| **Riscos potenciais** | Hidratação de placeholders ao calcular hash ou verificar assinatura. Exclusão na nuvem ao mover para fora da raiz sincronizada. Corrida no inventário de apps. Corrupção de dados com duas instâncias. Escape de HTML levando a execução de código. |
| **Rebaixados após medição** | Estouro do `localStorage` (snapshots reais de 90–220 KB). Custo do arquivo único de snapshots (cerca de 4 MB no limite de 20 scans). |
| **Hipóteses de otimização** | Fila de diretórios em Node (cerca de 1,5–2× sem mais memória). Rust no mínimo igual ao substituto em C#. Hash em etapas. lit-html reduzindo o tempo de renderização. Gravar o resultado em arquivo reduzindo o pico de memória. |

---

## 1.14.1 — Security & Stability · 🔵 Implementado e validado tecnicamente (checklist manual pendente)

### 1. Objetivos
Fechar os riscos de segurança e integridade confirmados, **sem mudar o formato dos dados nem a identidade visual**.

### 2. Problemas corrigidos e progresso

Evidência: **U** = teste unitário, **I** = teste de integração (main.js em VM ou scanner real sobre fixtures), **R** = execução real do Electron em desenvolvimento com `userData` isolado, **P** = execução real dos executáveis **empacotados** (Portable e `win-unpacked`; o `app.asar` do Setup é idêntico, byte a byte), **M** = teste de mutação (a proteção removida faz o teste falhar), **C** = inspeção de código.

| Item | Status | Evidência | Observação |
|---|---|---|---|
| IDs únicos de duplicados e normalização de snapshots antigos | 🔵 | U, I | SHA-256 do caminho normalizado; snapshots antigos recebem IDs novos só em memória. |
| Proteção de pastas sincronizadas | 🔵 | U, I, R, P | Registro (SyncRootManager e contas do OneDrive), variáveis de ambiente, nomes de clientes e marcadores do Dropbox. Detecção incompleta bloqueia mover e suspende hash e assinatura. A restauração nunca é bloqueada. |
| Aviso de detecção indisponível e **Repetir detecção** | 🔵 | U, P | Aviso nas abas Candidatos e Duplicados e no erro de mover, sem opção de ignorar a proteção. Repetir detecção roda de novo sem reiniciar o app (confirmado no empacotado). |
| Trava de instância única | 🔵 | R, P | A segunda instância sai e foca a primeira, no Portable e no `win-unpacked`. O modo de rechecagem elevada não disputa a trava (testado sem UAC). |
| Portable: extração em pasta própria por execução | 🔵 | P, U | **Bug encontrado no teste empacotado.** Com a pasta fixa padrão, abrir o Portable de novo apagava 16 dos 25 arquivos da cópia em uso e o scan seguinte falhava. Corrigido com `unpackDirName: true` (no electron-builder 26, `false` cai na pasta fixa). |
| Recuperação de operações interrompidas | 🔵 | I, M | Restauração interrompida depois do hard link é concluída só quando os dois nomes são comprovadamente o mesmo arquivo (identidade, `nlink`, caminho direto, política de restauração). Cópia entre volumes interrompida: só a cópia redundante é descartada, com a origem intacta e conferida. Exclusão permanente: a intenção é gravada antes de remover; parcial bloqueia restauração, intacta volta ao normal, concluída é registrada. Gravação de registros interrompida é reconciliada. Nada é sobrescrito. |
| Integridade das atualizações Portable | 🔵 | U, I, C | SHA-256 de `SHA256SUMS.txt`, tamanho, HTTPS só em hosts do GitHub, no máximo 5 redirecionamentos, novo hash antes de abrir. Fluxo completo testado contra um GitHub simulado (sem rede): íntegro, adulterado, sem checksum, sem entrada, tamanho errado, redirecionamento para outro host e arquivo trocado depois do download. **Integridade, não autenticidade.** |
| Atualização a partir da 1.14.0 | 🔵 | I | O código real da tag `v1.14.0` encontra, baixa e abre a release simulada com `SHA256SUMS.txt`. O Setup depende do `latest.yml` e do `.blockmap`, que a verificação da release exige. |
| Ordem das gravações do estado de atualização | 🔵 | I, M | Encontrado no teste isolado: um progresso gravado depois do estado final apagava o registro de integridade. As gravações agora são serializadas e atômicas. O problema já existia na 1.14.0: o arquivo baixado podia "sumir" e era preciso baixar de novo (reproduzido de forma intermitente com o código real da 1.14.0). |
| `SHA256SUMS.txt` automático e trava de publicação | 🔵 | U, P | Gerado pelo hook `afterAllArtifactBuild` sobre os artefatos finais. `npm run dist` termina com `release:verify`, que exige Setup, Portable, `.blockmap`, `latest.yml` e checksums conferindo. Testado no build real. |
| Content Security Policy | 🔵 | U, R, P | Scripts inline movidos para `boot-theme-init.js` e `boot-status.js`. Sem erros nem violações nos 5 temas × 2 idiomas × 10 abas, no empacotado. Script inline, código em string (violação `script-src`) e imagem remota bloqueados. |
| Bloqueio de navegação, novas janelas, webviews e permissões | 🔵 | R, P, C | `window.open` e navegação externa bloqueados nos executáveis empacotados. |
| Validação de remetentes e parâmetros IPC | 🔵 | U, I, R, P | Só o frame principal da janela, com a página empacotada. Caminhos locais apenas; configurações tipadas; chaves calculadas pelo main nunca vêm do renderer. |
| `path:open` restrito | 🔵 | I, R, P | Pasta abre no Explorer; arquivo só é mostrado na pasta, nunca executado; UNC e inexistentes recusados. |
| Revisão de `webPreferences` e do preload | 🔵 | U, R, P, C | `sandbox: true`, `webviewTag: false`. No empacotado, nem a página nem o mundo isolado do preload têm `require` ou `process`. O preload não expõe `ipcRenderer`. Fuses não alterados: o scanner depende de `RunAsNode`. |
| Corrida no inventário de aplicativos | 🔵 | I, R, P | O scan espera o inventário e a detecção de sincronização (limite de 10 s). Sem resposta, trata AppData e pastas sincronizadas como protegidas. |
| Cancelar o scan durante essa espera | 🔵 | I, M | Encontrado na revisão: o cancelamento era ignorado e o relatório abria sozinho depois. Agora o scan pendente é descartado. |
| Falhas do `localStorage` tratadas | 🔵 | C | Gravação com fallback que descarta o cache em vez de quebrar a interface. Sem teste automatizado de cota cheia. |
| Testes automatizados | 🔵 | — | 192 testes passam (`npm test`); `npm run check` e `npx knip` sem pendências. |
| GitHub Actions (CI inicial) | 🔵 | C | `.github/workflows/ci.yml` em `windows-latest`, com histórico completo para o teste que usa a tag `v1.14.0`. Ainda não executado no GitHub. |

### 3. Funcionalidades
Nenhuma funcionalidade nova. Novos rótulos de proteção ("pasta sincronizada com a nuvem", "inventário de aplicativos indisponível"), o aviso "não verificado: pasta sincronizada" na assinatura e o aviso com **Repetir detecção**.

### 4. Arquivos e componentes afetados
Alterados: `src/main/main.js`, `src/main/preload.js`, `src/main/quarantine-source.js`, `src/scanner/scanner.js`, `src/scanner/cleanup-context.js`, `src/renderer/index.html`, `src/renderer/renderer.js`, `src/renderer/candidate-space.js`, `src/renderer/candidate-batch-actions.js`, `src/renderer/i18n.js`, `src/renderer/i18n/*.json`, `package.json` (scripts e configuração do build), `README.md`, `README.en.md`, testes existentes (harness).
Novos: `src/main/sync-roots.js`, `src/main/ipc-guard.js`, `src/main/update-integrity.js`, `src/main/quarantine-recovery.js`, `src/renderer/boot-theme-init.js`, `src/renderer/boot-status.js`, `scripts/release-checksums.js`, `scripts/after-all-artifact-build.js`, `tests/security-hardening.test.js`, `tests/release-checksums.test.js`, `.github/workflows/ci.yml`.

### 5. Dependências técnicas
Nenhuma dependência nova. A detecção de pastas sincronizadas usa o PowerShell já usado pelo app.

### 6. Riscos de regressão
- Detecção conservadora protegendo pastas legítimas demais (por exemplo, uma pasta chamada `Box` direto no perfil).
- Se o PowerShell falhar, nada pode ser movido para a quarentena até a detecção voltar a funcionar.
- O início do scan espera o inventário e a detecção (cerca de 1–6 s na primeira vez da sessão).
- Releases sem `SHA256SUMS.txt` exigem download manual no Portable a partir da 1.14.1.
- `unpackDirName: true` depende de como o electron-builder 26 lê a opção; um teste falha se esse código mudar.
- Restauração entre discos interrompida durante a cópia deixa um arquivo parcial no destino, que não é apagado automaticamente (não dá para provar que é do DiskSnoop); a restauração fica recusada até a remoção manual.
- A 1.14.0 ignora os campos novos de exclusão interrompida; voltar para ela não bloqueia a restauração de um item parcialmente excluído.

### 7. Critérios de aceitação
| Critério | Situação |
|---|---|
| IDs únicos em todos os itens de um scan | Atendido (U) |
| Pastas sincronizadas protegidas, sem hash e sem assinatura, inclusive com detecção incompleta | Atendido (U, I, R, P) |
| Bloqueio explicado, com nova detecção sem reiniciar e sem como ignorar a proteção | Atendido (U, P) |
| Atualizações inválidas rejeitadas; download antigo sem verificação bloqueado | Atendido (U, I) |
| Atualização da 1.14.0 para a 1.14.1 possível | Atendido com o código real da 1.14.0 e GitHub simulado (I); release real pendente |
| Publicação sem checksums impossível pelo fluxo do projeto | Atendido (U, P) |
| A segunda instância apenas foca a primeira, sem afetar a cópia em uso | Atendido (P) |
| A rechecagem elevada continua funcionando | Atendido sem UAC (R, P); fluxo com UAC pendente |
| Nenhuma violação de CSP nos 5 temas × 2 idiomas | Atendido (R, P) |
| Registros antigos restauram sem sobrescrever | Atendido (I) |
| Recuperação após interrupções em mover, restaurar, excluir, gravar e reconciliar | Atendido (I, M) |
| Setup instalado e atualização pelo electron-updater | Pendente (manual) |

### 8. Testes
Unitários dos módulos novos. Integração com o `main.js` numa VM, o scanner real sobre fixtures temporárias e um GitHub simulado para o fluxo de atualização (inclusive com o código real da 1.14.0). Recuperação a partir de estados gravados que simulam cada interrupção. Testes de mutação nas proteções de recuperação, na fila de gravação do estado de atualização e no cancelamento do scan. Execução real dos executáveis empacotados com `userData` isolado: inicialização, scan real de uma fixture, IPC, CSP, sandbox, instância única, configurações e persistência após reiniciar, quarentena e restauração, 5 temas × 2 idiomas × 10 abas e carregamento dos recursos locais. Pendente, manual: UAC, instalação do Setup, atualização real a partir de uma release publicada e conferência visual completa.

### 9. Migração e compatibilidade
- Nenhum formato persistido muda. O resultado do scan ganha campos novos e opcionais (`syncRootsReliable`, `appInventoryReliable`, `duplicateHashDisabled`). Registros de quarentena podem ganhar campos opcionais (`deletionStartedAt`, `deletionIdentity`, `deletionFootprint`, `recoveredRestore`, `recoveredDeletion`).
- Snapshots antigos com IDs de duplicados colididos recebem IDs determinísticos novos **em memória**, ao carregar, sem regravar o arquivo.
- Registros de quarentena das primeiras versões (sem raiz, scan ou identidade) continuam restaurando; IDs numéricos editados à mão também são aceitos. Registros sem identidade nunca são concluídos automaticamente.
- Downloads de atualização feitos pela 1.14.0, sem verificação, não são abertos: é preciso baixar de novo.
- Configurações salvas com tipo errado para uma chave conhecida são ignoradas na gravação; as já gravadas não mudam.

---

## 1.15.0 — Foundation Update · ⚪ Planejado

1. **Objetivos:** tornar dados e código evolutivos sem mudança visível, e criar a linha de base formal de medição.
2. **Problemas corrigidos:**
   - Hard links contados várias vezes (deduplicação por `dev` + `ino`, com `measurementVersion: 2`).
   - Tradução indevida de dados do usuário.
   - Enums e valores salvos em português.
   - Snapshots em um único arquivo.
   - Versão repetida em 5 lugares.
   - `toLocaleString("pt-BR")` fixo.
   - Atraso artificial de abertura.
   - Log de auditoria sem rotação.
   - `skippedPaths` sem limite.
   - Módulos compartilhados dentro de `renderer/`.
3. **Funcionalidades:**
   - **Benchmarks:** `bench/` com corpus sintético reproduzível, cache frio via VHDX, métricas por processo (`app.getAppMetrics()`) e tempo de renderização por aba. Linha de base da 1.14.1 publicada **antes** de qualquer mudança no scanner.
   - **Códigos canônicos e erros IPC** no formato `{code, params}`.
   - **Armazenamento:** `scans/<id>.json.gz` + `scans/index.json`.
   - **Build e qualidade:** esbuild, ESLint, `node --test`, Playwright `_electron`.
   - **Interface:** base do lit-html e migração de Configurações, Histórico e Atualização.
   - **Assinatura digital:** início do processo.
4. **Arquivos afetados:** novo `src/shared/`, persistência no `main.js`, `scanner.js`, `renderer.js` (3 abas), `i18n.js`, `package.json`, `bench/`, `tests/e2e/`.
5. **Dependências técnicas:** `lit` (runtime); `esbuild`, `eslint` e `@playwright/test` (desenvolvimento).
6. **Riscos de regressão:**
   - Migração dos registros da quarentena (o mais grave).
   - Caminhos de assets no asar depois do bundler.
   - Foco e scroll nas abas migradas.
   - Diferença visual entre o render antigo e o lit-html.
7. **Critérios de aceitação:**
   - Linha de base publicada.
   - Smoke tests no CI.
   - Capturas de tela sem diferença em 5 temas × 2 idiomas.
   - Fixtures da 1.10 à 1.14 carregam com os mesmos totais.
   - A 1.14.1 ainda lê a quarentena gravada pela 1.15.
8. **Testes:**
   - Migrações idempotentes.
   - **Interrupção durante a migração:** processo encerrado entre cada etapa.
   - Comparação visual por captura de tela.
   - Mover e restaurar de ponta a ponta.
9. **Migração:**
   - `quarantine.json` continua sendo um array; cada registro ganha `v: 2` e `state` canônico, **mantendo** `status` até a 2.0.
   - `scan-snapshots.json` é migrado e preservado como backup.

## 1.16.0 — Performance Update · ⚪ Planejado

1. **Objetivos:** reduzir tempo, CPU e RAM do scan em Node e da interface; criar o contrato de motor de varredura; **decidir sobre o motor nativo** com base em todos os critérios de D4.
2. **Problemas corrigidos:**
   - Progresso inventado e estimativa de tempo errada em scans parciais.
   - Piscar na busca.
   - `new RegExp` a cada texto traduzido.
   - Duplicados que só batem por nome.
   - IDs de pastas grandes que dependem da ordem da varredura.
3. **Funcionalidades:**
   - **Contrato de motor:** a listagem separada da agregação e da classificação; protocolo v2 e resultado gravado em arquivo.
   - **Scanner Node:** fila de diretórios limitada.
   - **Hash em etapas:** tamanho → primeiros e últimos 64 KB → hash completo.
   - **Progresso:** barra por bytes e etapas visíveis.
   - **Protótipo Rust somente leitura**, fora do instalador.
4. **Arquivos afetados:** `scanner.js` (dividido), `main.js`, `renderer.js`, `i18n.js`, `engine/` (experimental), `bench/`.
5. **Dependências técnicas:** linha de base da 1.15; toolchain Rust.
6. **Riscos de regressão:** ordem não determinística, pausar e cancelar com operações em andamento, `EMFILE`, pico de memória, mais grupos de "possível duplicado".
7. **Critérios de aceitação:**
   - Mesmos totais e mesmo conjunto de candidatos da 1.15.
   - O scanner Node só muda se ficar mais rápido sem passar de +20% de memória.
   - Pausar e cancelar respondem em menos de 500 ms.
   - **Relatório da decisão sobre o nativo** cobrindo velocidade, CPU, RAM, precisão, estabilidade e custo de manutenção, de ponta a ponta e com cache frio.
8. **Benchmarks:** corpus, `C:\Windows`, perfil e pasta de desenvolvimento; cache frio e quente; 5 execuções com mediana e p90.
9. **Migração:** formato de scan v2 com a mesma medição da 1.15; o renderer lê v1 e v2.

## 1.17.0 — Intelligent Cleanup · ⚪ Planejado

1. **Objetivos:** recomendações mais úteis e mais explicadas, sem afrouxar proteções.
2. **Problemas corrigidos:** Sobras de Apps limitada a 2 GB ou mais, duplicados só para leitura, espaço "liberado" que não foi liberado, protocolo de IA só em português.
3. **Funcionalidades:**
   - **Regras como dados**, com fixtures.
   - **Ações externas recomendadas**, mostradas e nunca executadas.
   - **Caches de desenvolvimento** detectados.
   - **Sobras de Apps** com primeiro nível de cada raiz e registro de desinstalação.
   - **Duplicados:** "manter esta, mover as outras", só com hash confirmado.
   - **Quarentena:** lembretes de retenção (**sem exclusão automática por padrão**, D6).
   - **IA:** caminhos anonimizados.
   - **lit-html:** Candidatos, Duplicados, Sobras e Quarentena.
4. **Arquivos afetados:** `src/shared/rules/`, `scanner.js` (pastas-âncora), lógica de sobras sai do renderer, `candidate-ai-analysis.js`, `main.js`, i18n.
5. **Dependências técnicas:** 1.15 e 1.16.
6. **Riscos de regressão:** uma regra nova marcar como "baixo risco" algo que não é (regra nova nasce no máximo como "revisar"), pasta de app instalado marcada como sobra, mover a cópia errada de um duplicado.
7. **Critérios de aceitação:** toda regra com fixtures, teste golden do corpus, testes de segurança passando, validação numa VM.
8. **Testes:** suite de regras, integração em lote, **interrupção durante movimentação em lote**, paridade de i18n.
9. **Migração:** `CLEANUP_CONTEXT_VERSION` vai para 4; relatórios antigos ficam só para leitura.

## 1.18.0 — Native Engine · ⚪ Planejado (depende da decisão na 1.16)

1. **Objetivos:** motor Rust **somente leitura** (D3) como padrão no Windows x64, com o motor Node como alternativa.
2. **Problemas corrigidos:** detecção precisa de placeholders de nuvem por atributos (nunca lidos), hard links por FileId, tamanho alocado, tipos de reparse point.
3. **Funcionalidades:**
   - Executável à parte, `disksnoop-engine.exe`, sem rede e sem nenhuma API de escrita.
   - Listagem com `GetFileInformationByHandleEx(FileIdBothDirectoryInfo)`.
   - Lotes por diretório; a classificação continua em JS.
   - Escolha de motor (Automático / Nativo / Compatibilidade), com troca automática se o helper falhar.
4. **Arquivos afetados:** `engine/`, seleção do motor no `main.js`, `extraResources`, CI, Configurações.
5. **Dependências técnicas:** contrato e decisão da 1.16; **assinatura digital**; Rust no CI.
6. **Riscos de regressão:** antivírus bloquear o helper, caminhos longos e Unicode, totais diferentes por desenho, ARM64 usando o motor Node.
7. **Critérios de aceitação:**
   - Os critérios da decisão se confirmam no build de release.
   - Equivalência no corpus, com diferenças documentadas.
   - Troca automática testada.
   - Zero falhas.
   - **Nenhum conteúdo lido**, verificado por auditoria do código e teste com placeholders.
8. **Benchmarks:** Node contra nativo, de ponta a ponta, com cache frio e quente.
9. **Migração:** formato de scan v3, `measurementVersion: 3` e aviso nas comparações.

## 1.19.0 — Storage Explorer · ⚪ Planejado

1. **Objetivos:** ver onde está o espaço, o que mudou e o que pode ser removido.
2. **Problemas corrigidos:** tamanhos de pasta descartados e medidos de novo depois; ausência de mapa visual.
3. **Funcionalidades:** árvore compacta guardada por scan, com consulta por trechos pelo processo principal; treemap colorido por risco; tamanho lógico ou no disco; "o que cresceu" por pasta; lit-html em Pastas, Arquivos e Conteúdo.
4. **Arquivos afetados:** armazenamento do `main.js`, `large-folder-tree.js`, `content-browser.js`, novo `treemap.js`, `overview-comparison.js`.
5. **Dependências técnicas:** 1.15 e 1.18 (ou motor Node, só com tamanho lógico).
6. **Riscos de regressão:** tamanho dos snapshots, memória do processo principal, desempenho do treemap, acessibilidade do canvas.
7. **Critérios de aceitação:** limites de tamanho e tempo definidos a partir das medições da 1.15; diferença por pasta correta no corpus.
8. **Benchmarks:** tamanho e tempo de gravação e leitura da árvore, memória e renderização.
9. **Migração:** scans sem árvore pedem um novo scan; a comparação por pasta só funciona entre scans com árvore.

## 2.0.0 — Consolidação · ⚪ Planejado

1. **Objetivos:** remover o legado e estabilizar os contratos, sem funcionalidades novas.
2. **Problemas corrigidos:** dicionário de tradução renderizada removido, campos antigos em português deixam de ser gravados, `scan-snapshots.json` arquivado, configurações v3.
3. **Funcionalidades:** documentação de arquitetura, modelo de ameaças, `SECURITY.md`, página pública de benchmarks. A Lixeira opcional (D1) fica para a 2.x.
4. **Arquivos afetados:** todos, para limpeza.
5. **Dependências técnicas:** todas as abas migradas.
6. **Riscos de regressão:** perder a capacidade de restaurar itens antigos. **Proibido por D7.**
7. **Critérios de aceitação:** zero texto em português na interface em inglês, verificado automaticamente; matriz de atualização a partir da 1.10, 1.14, 1.15 e 1.18.
8. **Testes:** suite completa de ponta a ponta e **interrupção em cada migração**.
9. **Migração:** downgrade para antes da 1.15 deixa de ser suportado; a leitura de dados antigos continua para sempre.
