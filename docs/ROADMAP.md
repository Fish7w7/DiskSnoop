# Roadmap técnico do DiskSnoop

> Documento vivo. A versão oficial publicada é a **1.14.1** (tag `v1.14.1`, commit `bbe4a47`). A 1.15.0 está em desenvolvimento na branch `release/1.15.0` e só é publicada com aprovação explícita do mantenedor.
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
| 1.14.1 | Security & Stability | 🚀 Publicado (validações manuais pendentes, ver a seção da versão) | — |
| 1.15.0 | Foundation Update | 🔵 Implementado: F0 a F9 validadas, versão 1.15.0 definida e builds oficiais gerados em 17/12/2026. Validações manuais, CI no GitHub e publicação pendentes | 1.14.1 |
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

## 1.14.1 — Security & Stability · 🚀 Publicado (validações manuais pendentes)

Publicada em 13/12/2026 (tag `v1.14.1`). A publicação **não** valida os itens manuais abaixo: eles continuam pendentes até a confirmação do mantenedor. Os itens da tabela seguinte mantêm o status técnico (🔵) que tinham no lançamento.

### 0. Validações pendentes

| Validação | Depende de | Situação | Bloqueia a 1.15? |
|---|---|---|---|
| Rechecagem elevada com o prompt do UAC | Mantenedor (UAC) | Pendente | Não. A 1.15 não altera esse fluxo; refazer antes de publicar a 1.15. |
| Instalação do Setup numa máquina limpa ou VM | Mantenedor | Pendente | Não. Refazer com o Setup da 1.15 (F9). |
| Atualização real 1.14.0 → 1.14.1 pela release publicada (Setup e Portable) | Mantenedor | Pendente (agora possível: a release existe) | Não, mas é a base do teste 1.14.1 → 1.15.0 (F9). |
| Conferência visual completa (5 temas × 2 idiomas) | Mantenedor | Pendente | Não. As capturas da linha de base da 1.15 (F1) servem de apoio. |
| Execução do workflow `ci.yml` no GitHub | Mantenedor (aba Actions) | ✅ Confirmada em 14/12/2026: execução 49177829964 (push em `main`, commit `bbe4a47`) concluída com sucesso, todas as etapas verdes | Não. |
| Cota cheia do `localStorage` | Teste automatizado | Sem cobertura | Não. |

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
| GitHub Actions (CI inicial) | 🔵 | C | `.github/workflows/ci.yml` em `windows-latest`, com histórico completo para o teste que usa a tag `v1.14.0`. Executado com sucesso no GitHub (execução 49177829964). |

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

## 1.15.0 — Foundation Update · 🔵 Implementado (builds oficiais gerados; validações manuais e publicação pendentes)

Branch `release/1.15.0`, criada a partir de `v1.14.1` (`bbe4a47`). Planejamento aprovado em 14/12/2026, com a divisão nas fases F0 a F9. Cada fase é validada e só recebe commit com autorização. Push, merge, tag e publicação também dependem de autorização.

### 1. Objetivos
Tornar dados e código evolutivos **sem mudança visível**, com uma linha de base formal de medição. Nenhuma funcionalidade da 1.16 ou posterior, nenhum motor Rust, nenhum redesign e a versão oficial (`package.json`) ficou em 1.14.1 durante o desenvolvimento (trocada para 1.15.0 na finalização, em 17/12/2026).

### 2. Fases

| Fase | Escopo | Status |
|---|---|---|
| F0 | Branch, roadmap e validações pendentes da 1.14.1 | 🟢 Validado (aprovado em 14/12/2026) |
| F1 | Linha de base da 1.14.1: `bench/`, corpus, métricas, render por aba, capturas, fixtures de dados antigos | 🟢 Validado (aprovado em 14/12/2026; cache frio pendente, não bloqueia a F2) |
| F2 | `node --test`, ESLint, esbuild (só o renderer), Playwright no CI | 🟢 Validado (aprovado em 14/12/2026; o CI ampliado ainda não rodou no GitHub). Detalhes abaixo. |
| F3 | Durabilidade das gravações, rotação do log de auditoria, limite de `skippedPaths`, fim da espera artificial, versão centralizada, formatação por idioma | 🟢 Validado (aprovado em 14/12/2026, com os ajustes finais). Detalhes abaixo. |
| F4 | Códigos canônicos, erros IPC `{code, params}`, migração da quarentena | 🟢 Validado (aprovado em 16/12/2026). Detalhes abaixo. |
| F5 | Snapshots em `scans/<id>.json.gz` + `scans/index.json` | 🟢 Validado (aprovado em 16/12/2026, com os ajustes finais). Detalhes abaixo. |
| F6 | Hard links e `measurementVersion: 2` | 🟢 Validado (aprovado em 16/12/2026, com os ajustes finais). Precisão mantida; o aumento de memória em `C:\Windows` (meta de 5% não atingida) foi aceito. Detalhes abaixo. |
| F7 | Tradução restrita aos textos da interface | 🟢 Validado (aprovado em 17/12/2026, com os ajustes finais). Diferenças visuais e limitações documentadas aceitas. Detalhes abaixo. |
| F8 | Modularização inicial e lit-html em Configurações, Histórico e Atualização | 🟢 Validado (aprovado em 17/12/2026, com o Portable real e o knip concluídos). Detalhes abaixo. |
| F9 | Consolidação: benchmarks comparativos, matriz de compatibilidade, build e documentação da assinatura digital | 🟢 Validado (aprovado em 17/12/2026). Detalhes abaixo. |

#### F2 — Build e qualidade (🟢 Validado em 14/12/2026)

- **esbuild, só no renderer.** `npm run build` gera `src/renderer/dist/renderer.bundle.js` (IIFE, sem minificação nem source map, não versionado) a partir de `src/renderer/bundle-entry.js`, com os 10 scripts que o `index.html` carregava, na mesma ordem. `boot-theme-init.js`, `i18n.js` e `boot-status.js` continuam separados porque rodam antes do bundle. Main, preload e scanner não mudaram. O build falha com qualquer aviso do esbuild e com `eval`, `new Function`, timers com texto ou `import()` no bundle.
- **Pacote:** igual ao da 1.14.1, exceto os 9 fontes do renderer, trocados pelo bundle (`candidate-space.js` continua porque o main e o scanner o usam). `scripts/verify-package.js` roda no `dist` e no `dist:portable` e confere o `app.asar`: arquivos obrigatórios, scripts do `index.html`, `require` relativos do main e do scanner, ausência de testes, benchmarks, docs, fixtures, mapas e fontes empacotados, e o bundle idêntico ao gerado.
- **ESLint 10** (`eslint.config.js`): `@eslint/js` recomendado mais `no-eval`, `no-implied-eval`, `no-new-func` e `no-script-url`. Nenhuma regra de formatação. Os 21 problemas que já existiam estão em `eslint-baseline.json`, por arquivo e regra. `npm run lint` falha com qualquer problema novo e também com um problema corrigido que continue no baseline, para que não possa voltar. `--update-baseline` só reduz o registro (aceitar problema novo exige `--allow-new`).
- **Testes:** `npm test` gera o bundle e roda `node --test "tests/*.test.js"`, sem os scripts `test:*` individuais. São 199 testes: os 193 anteriores e 6 do bundle (`tests/renderer-bundle.test.js`). O teste de `ui-overlay` que procurava `custom-select.js` no HTML passou a conferir o bundle.
- **Playwright** (`npm run test:e2e`, `tests/e2e/smoke.spec.js`), com `--user-data-dir` isolado. Cobre:
  - abertura sem erros nem violações de CSP;
  - isolamento do renderer;
  - CSP bloqueando `eval`, `new Function` e script inline;
  - bloqueio de janelas e de navegação;
  - scan real pela interface;
  - as 10 abas em pt-BR e en-US;
  - quarentena de ida e volta e recusa de caminho protegido;
  - os 5 temas;
  - instância única.

  Os mesmos testes rodam no executável empacotado com `E2E_EXECUTABLE`.
- **CI:** build, sintaxe, lint, testes, knip e smoke tests do Electron.
- **Benchmark do app:** passou a usar só a interface, porque o bundle não expõe `render()` e `startScan()`. As referências da 1.14.1 foram regeneradas a partir da tag.
- **Dependência declarada:** `@electron/asar` 3.4.1 (desenvolvimento), a mesma versão que o electron-builder já instalava, usada por `verify-package.js`.
- **Capturas:** 80 de 100 idênticas à 1.14.1; as 20 diferentes (Quarentena e Histórico) mostram dados da execução (caminho da pasta de trabalho e duração do scan). Diferença aceita pelo mantenedor.
- **Pendências:** cache frio (desde a F1). **O novo CI (build, lint e smoke tests do Electron) ainda não foi executado no GitHub**; roda no primeiro push da branch.

#### F3 — Durabilidade e correções pequenas (🟢 Validado em 14/12/2026)

- **Gravações** (`src/main/durable-store.js`): temporário exclusivo `<arquivo>-<uuid>.tmp` → `fsync` → fecha → versão anterior em `<arquivo>.bak` (hard link, cópia se falhar) → `rename` com novas tentativas em EPERM/EACCES/EBUSY (até cerca de 3,3 s). Fila por arquivo; ler-alterar-gravar (`update`) dentro da fila. Formato JSON idêntico ao da 1.14.1. Na falha, o temporário é removido e o arquivo anterior fica intacto. A gravação final de `window-state.json` ao fechar é síncrona; ao sair, as filas são esvaziadas (limite de 3 s).
- **Backup × restauração:** o `.bak` é **criado** para todos os arquivos, inclusive `quarantine.json` (exceto `window-state.json`). A **restauração automática** do `.bak` vale para configurações, histórico, snapshots e estado das atualizações; **nunca para `quarantine.json`**, porque o `.bak` pode não ter a última movimentação. Com a quarentena ilegível, a lista e as operações são recusadas com aviso e os três arquivos (original, `.bak` e cópia em `Recovery/`) ficam para revisão manual.
- **Leitura:** arquivo ilegível é copiado para `Recovery/` (sem duplicar por conteúdo). Limpar o histórico apaga também os `.bak`, para que nada antigo volte.
- **Temporários na inicialização:** só nomes exatos de arquivos do DiskSnoop. Incompleto com destino válido → removido; incompleto sem destino válido → `Recovery/`; completo e o destino não existe (primeira gravação interrompida antes da troca) → só o mais novo pode virar o arquivo, e só se tiver a estrutura que o app grava (lista de objetos; na quarentena, `id` único e caminhos original e da quarentena em todo registro); senão ele e os mais antigos vão para `Recovery/`; igual ao destino → removido; mais antigo que o destino (exceto quarentena) → removido; o resto → `Recovery/`. Handoffs da rechecagem com mais de 10 min e `Updates/*.download` fora de download são removidos. Toda decisão vai para o log de auditoria.
- **Log de auditoria** (`src/main/audit-log.js`): 5 MB por arquivo, no máximo 5 contando o ativo (decisão A3). Fila única, `datasync` por entrada; `append` informa `persisted` e nunca lança erro. Rotação segura (falha na rotação não perde entradas: continuam no ativo). Linha cortada por queda é isolada com uma quebra de linha antes da próxima entrada. Entradas acima de 64 KB são truncadas e marcadas.
- **`skippedPaths`:** no máximo 500 caminhos, total `skipped` exato. A interface mostra "Mostrando 500 de 1.234…" quando a lista é parcial. Classificação, proteções e totais do scanner não mudam (teste real com 620 pastas negadas por ACL).
- **Boot:** sem tempo mínimo (`MIN_BOOT_MS` 900 ms / `MIN_READY_BOOT_MS` 420 ms removidos). A identidade visual continua.
- **Versão:** `package.json` → `app.getVersion()` → query `appVersion` do `loadFile` (sem API nova) → tela de boot e rótulo inicial; `appPaths.version` continua confirmando. Removidas as cópias do `index.html` e dos JSON de idioma; `local-changelog.js` mantém o histórico. Exe com metadados 1.14.1, iguais ao `package.json`.
- **Formatação:** os 7 `toLocaleString("pt-BR")` do renderer passaram a seguir o idioma escolhido.

**Evidências**
- `npm test`: 231/231 (eram 203). Novos: `durable-store` (14, com processos filhos mortos de verdade em cada etapa, 8 mortes aleatórias, disco cheio, arquivo travado pelo Windows, `rename` com erro, concorrência e fixtures antigas), `audit-log` (10, com mortes reais inclusive no meio da rotação), `scanner-skipped` (ACL real) e 3 na integração da quarentena e do histórico.
- **Mutação** (`npm run test:mutation`): 18/18 mutações pegas por testes que falham (gravação, fila, temporários, Recovery, quarentena estrita, `.bak` do histórico, persistência do log, rotação, linha cortada, limite e total de `skippedPaths`, remetente do IPC e caminhos sensíveis do Windows).
- **Playwright:** 5/5 no código de desenvolvimento e no executável empacotado (`tmp/bench/f3-release`, `verify-package` OK). Novos: versão vinda do `package.json`; em cada um dos 5 temas, a cor nativa da janela e todos os quadros do recarregamento até ficar pronto têm o brilho do tema; aviso de lista parcial em pt-BR e en-US. Portable aberto com `--user-data-dir` isolado: grava `settings.json` e `.bak`, sem temporários.
- **Boot** (`bench/app-bench.js --boot-only`, 7 execuções, cache quente, mesma sessão; F2 = worktree do commit `104de15`):

  | Mediana | F2 | F3 |
  |---|---|---|
  | Tela inicial, total | 3223 ms | 3029 ms |
  | Tela inicial, na página | 2824 ms | 2581 ms |
  | Com relatório, total | 3754 ms | 3173 ms |
  | Com relatório, na página | 3319 ms | 2772 ms |

  A espera removida era de pelo menos 420 ms em todo boot. O resto do tempo é quase todo `listDrives` (cerca de 2,5 a 2,8 s; consultas de saúde dos discos via PowerShell): processo principal até a navegação ≈ 0,4 s, HTML ≈ 0,15 s, os demais IPCs < 7 ms. Otimizar isso fica para a 1.16.
- **Custo das gravações** (`bench/write-cost.js`, HDD D:, mediana de 30):

  | Arquivo | Tamanho | 1.14.1 | F3 |
  |---|---|---|---|
  | settings.json | 0,2 KB | 1,5 ms | 41,9 ms |
  | quarantine.json | 21,5 KB | 1,7 ms | 24,1 ms |
  | history.json | 18,3 KB | 1,8 ms | 33,3 ms |
  | scan-snapshots.json | 1,2 MB | 7,3 ms | 58,7 ms |

  Quase todo o custo é o `fsync` no HD. As gravações acontecem por ação do usuário ou no fim do scan (histórico + snapshot ≈ +80 ms), fora do caminho do boot.
- Builds oficiais em `release/` intactos (hash conferido antes e depois).

**Ajustes da aprovação (14/12/2026):** política de backup × restauração explicitada; promoção de temporário com validação de estrutura (mutações D8 e D9); a interface explica que a rechecagem elevada só alcança os caminhos listados (aviso no painel e mensagem própria no resultado); custos das gravações e medições descartadas em [`docs/benchmarks/2026-12-14-f3.md`](benchmarks/2026-12-14-f3.md). Os ajustes da F2 estão no commit `104de15` (`@electron/asar` declarado, exceção do knip removida, lint que falha com baseline obsoleto).

**Diferenças visuais intencionais:** números em en-US com separador do inglês (1,234); aviso de lista parcial e do alcance da rechecagem; boot sem tempo mínimo; versão do boot preenchida pelo main.

**Pendências:** cache frio (desde a F1); CI ainda não executado no GitHub; consumo de `fsync` não medido em SSD.

#### F4 — Códigos canônicos e migração da quarentena (🟢 Validado em 16/12/2026)

- **Códigos canônicos** (`src/shared/codes.js`, um módulo só, usado pelo main, pelo scanner e pelo renderer):
  - **Estados da quarentena:** `pending-move`, `quarantined`, `restored`, `deleted`, `missing`, `conflict`. Os textos antigos são reconhecidos sem diferenciar acento e maiúsculas: as duas grafias de "Excluído permanentemente" e "Movimentação pendente".
  - **Tipos:** `file`, `directory`.
  - **Riscos:** `low`, `review`, `high`, `protected`. O texto antigo só pode elevar o risco para `protected`.
  - **Operações e estados das atualizações e da rechecagem.**
  - **54 códigos de erro.**
  - **Ações permitidas por estado:** restaurar e excluir só com `quarantined`; esquecer o registro só com `missing`; a limpeza mantém `quarantined`, `pending-move` e `conflict`.
  - Os campos que a 1.14.1 usa (`status`, `type`, `risk`/`security`) continuam sendo gravados.
- **Erros estruturados:** `AppError(code, params)` no main. O IPC responde `{ok: false, code, params, error}`, com `error` no idioma escolhido. O preload repassa `code` e `params`; o `contextBridge` descarta propriedades de `Error`, por isso o objeto lançado é simples. Quem lê só `error.message` continua funcionando.
  - O código nunca aparece na interface (teste unitário, mutação Q12 e Playwright em en-US).
  - Os textos em pt-BR são exatamente as mensagens anteriores; o log de auditoria continua em pt-BR.
  - A classificação das falhas de mover (nuvem, protegido, desatualizado) usa o código, e não o texto. Assim, os diálogos de sincronização continuam aparecendo em inglês.
  - Validação de remetente e de parâmetros inalterada. Nenhuma API nova no renderer.
- **Formato 2 de `quarantine.json`** (`src/main/quarantine-records.js`): continua um array. Cada registro ganha `v: 2`, `state`, `statusAtWrite` (o `status` que a própria 1.15 gravou) e `kind`; o `status` em português continua sendo derivado do `state`. Campos desconhecidos são mantidos. Os ids seguem a mesma regra da 1.14.1.
- **Migração conservadora:**
  - normaliza tudo em memória primeiro;
  - antes da primeira gravação que introduz o formato novo, guarda uma cópia íntegra, byte a byte, em `Recovery/quarantine.json.pre-v2-<sha16>` (temporário, `fsync`, conferência dos bytes);
  - se a cópia falhar, nada é gravado e a operação é recusada (`records.legacyBackupFailed`);
  - a gravação usa a durabilidade da F3;
  - é idempotente: um arquivo já no formato 2 e sem mudanças não é regravado;
  - uma nova cópia só é feita se uma versão antiga tiver alterado o arquivo;
  - entradas inválidas (não objeto) viram registros `conflict` com o conteúdo original em `invalidEntry`;
  - ids repetidos ou ausentes recebem ids estáveis;
  - nenhum registro é descartado.
- **Reconciliação `state` × `status`:** nenhum dos dois campos é aceito só por ser o mais novo.
  - `status === statusAtWrite` e de acordo com `state`: vale o `state`.
  - Sem `state` (gravado pela 1.14.1 ou regravado sem os campos novos): vale o `status`, se for conhecido.
  - `status` mudou numa transição que a 1.14.1 faz (em quarentena → restaurado, excluído ou ausente; pendente → em quarentena ou ausente; ausente → em quarentena): o registro fica bloqueado até o disco confirmar.
    - "Em quarentena": o item existe, não é link e a identidade bate, se registrada.
    - "Restaurado", "excluído" ou "ausente": o item não está mais na quarentena.
  - Qualquer outro caso vira `conflict`: `status` desconhecido, `state` desconhecido (versão futura), transição impossível, `state` contradizendo o próprio `status`, disco contradizendo, ou item que reapareceu com outra identidade.
  - Um registro em `conflict`:
    - guarda o `status` como estava, com `conflict: {reason, previousState, observedStatus, detectedAt}`;
    - bloqueia restaurar e excluir (`quarantine.conflict`);
    - é mantido pela limpeza;
    - aparece em **Ativos** como **Requer revisão** / **Needs review**, com explicação e com "Abrir na quarentena".
  - Um conflito é resolvido sozinho quando o disco passa a comprovar um estado. Toda decisão vai para o log de auditoria.
- **Checagem de estrutura da F3 ajustada:** para promover um temporário de `quarantine.json`, o `originalPath` pode ser vazio (a 1.14.1 grava assim os itens achados na pasta da quarentena sem registro) e o `id` pode ser numérico (regra de id da 1.14.1). Restaurar um registro sem origem continua bloqueado (`quarantine.originUnconfirmed`); `id` e `quarantinePath` continuam obrigatórios. Teste: temporário recuperado com `originalPath` vazio em `tests/durable-store.test.js`.
- **Recuperação de operações interrompidas** nos dois formatos, com as mesmas verificações de identidade da 1.14.1: movimentação pendente, restauração concluída, restauração via hard link, exclusão parcial (só pode ser concluída), item ausente, cópia entre volumes e divergência entre registro e disco. Nenhuma estratégia destrutiva nova.

**Evidências**
- **`npm test`:** 248/248 (eram 232).
  - Novo `tests/quarantine-migration.test.js` (16 testes), com o código real da tag `v1.14.1` (`tests/helpers/legacy-release.js`, `git archive` em `tmp/legacy`).
  - **Códigos:** grafias antigas e aliases; riscos e tipos dos relatórios 1.10.0 a 1.14.1 iguais à regra anterior.
  - **Normalização:** fixture 1.10–1.14.1, todos os campos preservados; idempotência em 3 rodadas; entradas inválidas, ids repetidos e estado de versão futura; 9 casos de reconciliação.
  - **Migração em disco:** cópia byte a byte; sem regravação; mover e restaurar no formato 2.
  - **Interrupções:** falha da cópia (nada gravado); falha no `rename` e disco cheio depois da cópia; 10 mortes reais do processo durante a migração, sempre com a cópia antes do formato novo.
  - **Ciclo 1.14.1 → F4 → 1.14.1 → F4 → 1.14.1 → F4.**
  - **Campos removidos e mudanças impossíveis:** conflito, bloqueio com o código, texto em en-US e resolução quando o disco confirma.
  - **1.14.1 interrompida** ao mover e ao excluir (arquivo travado de verdade por outro processo).
  - **Recuperação** nos formatos 1.14.1 e 2.
  - **Catálogo de erros:** completo nos dois idiomas, com os mesmos parâmetros.
- **Ciclo com a 1.14.1 real:**
  - 1.14.1 move A e B.
  - F4 migra (cópia em `Recovery/`) e move C.
  - 1.14.1 lê o formato 2, restaura A, exclui B e move D, deixando o `state` antigo em A e B e mantendo os campos desconhecidos.
  - F4 confirma no disco: A restaurado, B excluído, C e D em quarentena, com uma nova cópia antes de regravar. Depois restaura D.
  - 1.14.1 vê os 4 registros.
  - F4 restaura C.
  - Nenhum dado perdido.
- **Mutação:** 13/13 da F4 pegas por testes que falham (Q1–Q13; sem estouro de tempo; o script agora exige que os testes passem na cópia sem mutação e mostra qual teste pegou cada mutação). Q1–Q13 cobrem:
  - conflito restaurável;
  - restauração sem o bloqueio explícito;
  - transição aceita sem conferir o disco;
  - `status` alterado mantendo o estado antigo;
  - migração sem cópia;
  - gravação apesar de a cópia falhar;
  - entrada inválida esvaziada;
  - status desconhecido lido como "em quarentena";
  - item que voltou aceito sem identidade;
  - limpeza apagando conflitos;
  - estado de reserva acionável no renderer;
  - código no lugar do texto;
  - falhas de mover sem explicação em inglês.

  D1, D2 e D6 da F3 tinham texto desatualizado (D6 desde o ajuste final da F3) e foram atualizadas e pegas de novo. As demais da F3 não foram repetidas.
- **Playwright:** 5/5. Novo no teste do scan real: um registro em conflito em en-US aparece em **Ativos** como "Needs review", com explicação, botões bloqueados e nenhum código na tela; a API devolve `quarantine.conflict` com o texto em inglês, e arquivo e registro ficam intactos. Build empacotado em `tmp/bench/f4-release`: `verify-package` OK (agora exige `src/shared/codes.js` e confere os `require` de `src/shared`).
- **Desempenho** ([`docs/benchmarks/2026-12-14-f4.md`](benchmarks/2026-12-14-f4.md)): cerca de 2,7 µs por registro além do `JSON.parse` (3,9 ms com 1.000 registros, 207 ms com 50.000); a migração é feita uma vez (cerca de 98 ms com 1.000 registros, no HDD).
- Lint 0 novos e 0 obsoletos; knip limpo; builds oficiais em `release/` intactos (hash conferido).

**Diferenças visuais intencionais:** o estado excluído aparece como "Excluído permanentemente", com acento (o valor gravado continua sem acento, como a 1.14.1 compara). Novo estado **Requer revisão** com explicação. As mensagens de erro da quarentena e dos caminhos seguem o idioma escolhido.

**Riscos e limitações:** `statusAtWrite` depende de a 1.14.1 manter campos desconhecidos (verificado com o código da tag). Uma ferramenta que reescreva o `status` para o mesmo texto não é detectada, mas o disco ainda é conferido na recuperação. Os erros do fluxo de atualização e do handoff da rechecagem continuam sem código (F7). O CI precisa das tags (`fetch-depth: 0`, já configurado); sem a tag `v1.14.1`, os testes de compatibilidade falham em vez de serem pulados.

#### F5 — Persistência dos snapshots (🟢 Validado em 16/12/2026)

- **Armazenamento** (`src/main/scan-store.js`, só `zlib` e `crypto` do Node):
  - `scans/<nome>.json.gz`: um relatório por arquivo, com a entrada inteira (`{id, date, drive, result, ...}`, campos desconhecidos incluídos).
  - `scans/index.json` (durável, F3, com `.bak`): `format`, `legacy` (tamanho, data e id + SHA-256 de cada entrada de `scan-snapshots.json` já vista) e, por relatório, só `id`, `date`, `drive`, `sha256`, `bytes`, `origin` (e `resultId` quando difere do id; `conflict` quando há outro relatório com o mesmo id no arquivo antigo).
  - `scans/removed.json` (durável, F3, com `.bak`, **independente do índice**): `clearedAt`, `lostAt` e os relatórios removidos (id, SHA-256, data, motivo `cleared` ou `retention`), até 1.000. É gravado **antes** do índice em toda limpeza e retenção.
  - O nome do arquivo vem sempre do id, nunca do índice: dígitos, minúsculas, `_` e `-` (até 64) ficam como estão; qualquer outro id vira `h.<sha256>`. Nada no índice consegue apontar para fora da pasta.
  - `scans/` precisa ser uma pasta comum dentro da pasta de dados (sem link, junction ou outro ponto de reparse; caminho real conferido). Arquivos de relatório que são links não são lidos.
  - Limites antes de descompactar ou interpretar: 64 MB compactado e 128 MB de JSON por relatório (`maxOutputLength` do zlib), 4 MB para o índice, 512 MB para `scan-snapshots.json`.
  - Uma fila única para gravar, importar, aplicar a retenção e limpar.
- **Gravação de um relatório:** JSON → gzip → `<nome>-<uuid>.tmp` (arquivo novo, `fsync`) → `rename` (com novas tentativas, F3) → releitura, descompactação e conferência do SHA-256 → só então o índice o lista. Um relatório que não lê de volta idêntico vai para `scans/Recovery/` e não entra no índice. Um id já guardado com outro conteúdo é recusado (`scans.idConflict`), e o guardado fica.
- **Migração de `scan-snapshots.json`:**
  - na primeira abertura, em segundo plano, depois da janela;
  - cada relatório é copiado e só conta como migrado depois de gravado, relido e conferido;
  - `scan-snapshots.json` **não é alterado, renomeado nem apagado** pela migração; ele mesmo é o backup;
  - idempotente: rodar de novo não regrava nada (identificação por id + SHA-256 da entrada);
  - ids repetidos: vale o primeiro; o outro fica no arquivo antigo e o conflito vai para o log de auditoria;
  - entradas que não são relatório ficam no arquivo antigo e são contadas no log;
  - só são copiados os relatórios que a retenção manteria;
  - os ids são preservados, e com eles as referências do histórico e da quarentena (`scanId`).
- **Sem gravação dupla:** relatórios novos vão só para `scans/`. A 1.14.1 continua lendo e gravando `scan-snapshots.json`.
- **Política entre os formatos** (ao abrir, quando `scan-snapshots.json` mudou desde a última vez):
  - id novo, criado pela versão antiga: copiado uma única vez;
  - mesmo id e mesmo conteúdo: nada a fazer;
  - mesmo id e conteúdo diferente (entre os formatos ou dentro do arquivo antigo): fica o de `scans/` (ou o primeiro do arquivo); o outro continua em `scan-snapshots.json`, intacto, e o conflito vai para o log. O relatório guardado é marcado com `conflict`: continua abrindo na interface, mas **não é usado para verificar itens da quarentena** (mover é recusado como não verificado, `source.unverified`), porque as duas versões divergem e a 1.14.1 verificaria contra a outra;
  - relatório removido do arquivo antigo (retenção ou limpeza feitas pela 1.14.1): não é apagado de `scans/`;
  - relatório que a retenção já descartou ou que foi limpo: nunca é importado de novo (`removed.json`: ids removidos e `clearedAt`).
- **Recuperação e reconstrução** (ao abrir):
  - temporário completo de um relatório que não existe: vira o relatório; incompleto ou de outro id: `scans/Recovery/`; igual ao guardado: removido;
  - temporários do índice: regras da F3;
  - relatório que o índice não lista (interrupção antes de atualizar o índice): conferido e adotado;
  - relatório que não lista e está danificado: `scans/Recovery/`, nunca apagado;
  - índice ilegível: `.bak`; se o `.bak` também estiver ilegível, o índice é reconstruído a partir dos relatórios, com cópias em `scans/Recovery/`. Como `removed.json` é um arquivo à parte, a reconstrução continua sabendo o que foi limpo ou descartado e não reimporta nada disso;
  - `removed.json` e seu `.bak` também ilegíveis (ou ausentes com um índice existente): um novo registro é criado com `lostAt` (o momento da perda) e só relatórios de `scan-snapshots.json` **posteriores** a `lostAt` são importados; os anteriores ficam no arquivo antigo, intactos;
  - removido no registro mas ainda no índice (interrupção entre os dois): a remoção é concluída;
  - relatório listado ausente ou danificado: aparece como indisponível, os outros abrem normalmente; o danificado fica no lugar e uma cópia vai para `scans/Recovery/`;
  - índice de uma versão mais nova: lido e nunca regravado (gravar e limpar são recusados com `scans.newerFormat`);
  - arquivos com outros nomes nunca são tocados.
- **Retenção:** os 20 mais recentes (por data), como antes, mais o relatório da entrada mais recente do histórico, que a quarentena usa para conferir cada item. Os descartados são registrados em `removed.json`, depois sai o índice e só então os arquivos são removidos.
- **Limpar histórico:** primeiro `scans/` (`removed.json` com `clearedAt` e os ids limpos, depois o índice, os arquivos e o `.bak` do índice), depois `history.json` e `scan-snapshots.json` (esvaziado, como a 1.14.1 faz) e os `.bak`. Uma limpeza interrompida é concluída na próxima abertura. Os backups em `Recovery/` e `scans/Recovery/` nunca são lidos como relatórios.
- **`scan-snapshots.json`:** a 1.15 o mantém **intacto** na migração, na importação de relatórios da 1.14.1, na retenção, na reconstrução do índice e na gravação de scans novos. A única alteração é **Limpar histórico**, a pedido do usuário: ele é esvaziado (`[]`), como a 1.14.1 já fazia, e seu `.bak` é apagado.
- **Interface:** nenhuma mudança visual. A aba Histórico mostra "Snapshot ausente" para relatórios indisponíveis, como antes. 4 códigos de erro novos (`scans.*`) nos dois idiomas.

**Evidências**
- **`npm test`:** 274/274 (eram 248). Novo `tests/scan-store.test.js` (26 testes), com arquivos reais em `tmp/`:
  - migração dos relatórios das versões 1.10.0 a 1.14.1, com campos desconhecidos nos dois níveis, e `scan-snapshots.json` byte a byte igual depois;
  - migração repetida 3 vezes sem regravar nada;
  - ids repetidos, entradas inválidas e conflito de conteúdo;
  - retenção com o relatório protegido;
  - relatórios criados pela versão antiga copiados uma vez; conteúdo alterado pela versão antiga não sobrescreve; relatório descartado pela retenção não volta;
  - limpeza sem reimportação (inclusive de um relatório antigo que a 1.15 nunca tinha visto) e limpeza interrompida;
  - interrupção antes do índice, durante a compactação e durante a gravação;
  - temporários completos, incompletos e iguais;
  - disco cheio e falha de `rename`;
  - relatório que não lê de volta idêntico;
  - 12 gravações concorrentes e uma limpeza entre gravações;
  - **8 mortes reais do processo durante a migração** de 20 relatórios de 1 MB (as 8 antes de o índice ser gravado), sempre concluída na abertura seguinte, sem temporários e com o arquivo antigo intacto;
  - relatório corrompido, trocado e ausente, sem afetar os outros;
  - órfão inválido preservado; índice e `.bak` corrompidos, com reconstrução;
  - limites: relatório inflado (8 MB em poucos KB) recusado, listado ou órfão; relatório grande demais recusado; índice grande demais;
  - ids com `..\`, `/`, unidade e maiúsculas; entrada do índice apontando para fora; `scans/` trocada por junction;
  - índice de versão mais nova;
  - **ajustes da aprovação:** índice e `.bak` corrompidos sem reimportar relatórios limpos ou descartados (com a retenção maior, para que voltassem sem o registro); registro também perdido (`lostAt`: só os posteriores entram); retenção interrompida entre o registro e o índice; conflito de id que abre o relatório mas recusa a verificação; e, na quarentena real, mover recusado com `source.unverified` e o arquivo no lugar.
- **Ciclo com a 1.14.1 real** (`main.js` da tag, scans pelo fluxo real de `scan:start` com um scanner simulado):
  1. 1.14.1 faz o scan A.
  2. 1.15 copia A e faz o scan B, gravado só em `scans/` (`scan-snapshots.json` byte a byte igual).
  3. 1.14.1 abre A; B aparece no histórico como "Snapshot ausente" (aceito em A4); faz o scan C.
  4. 1.15 reconhece C; A, B e C abrem; o índice tem 3 relatórios; o arquivo antigo continua só com A e C.
  5. Limpar histórico na 1.15: a 1.14.1 vê o histórico vazio e a 1.15 não traz nada de volta.
- **Quarentena:** os 248 testes anteriores passaram sem mudança. Os que movem itens gravam o relatório em `scan-snapshots.json` e agora passam pela migração e pela leitura de `scans/`.
- **Mutação:** 17/17 da F5 pegas por testes que falham (N1–N17, sem estouro de tempo, com a linha de base conferida). N2 e N3 foram reescritas para o registro novo e pegas de novo; N14–N17: registro ignorado na importação, `lostAt` ignorado, relatório em conflito verificando a quarentena, retenção não registrada antes do índice. Lista das N1–N13:
  - relatório listado sem releitura;
  - limpeza interrompida adotando o que foi limpo;
  - relatórios anteriores à limpeza reimportados;
  - órfão inválido apagado em vez de preservado;
  - pasta sem conferência de link;
  - nome de arquivo tirado do id;
  - retenção descartando o relatório da quarentena;
  - descompactação sem limite;
  - relatório diferente do índice aceito;
  - qualquer temporário promovido;
  - relatórios fora do índice não adotados;
  - limpar histórico sem limpar `scans/`;
  - relatório novo gravado também no formato antigo.

  D6 e D8 da F3 tiveram o texto atualizado (a estrutura dos arquivos gerenciados virou uma opção do `durable-store`) e foram pegas de novo. As demais não foram repetidas.
- **Desempenho** ([`docs/benchmarks/2026-12-16-f5.md`](benchmarks/2026-12-16-f5.md)): com 20 relatórios de 2.000 candidatos, gravar caiu de 1.181 para 133 ms, abrir um relatório de 216 para 23 ms e o histórico de 241 para 6 ms. O pico de memória deixou de crescer com o número de relatórios guardados. Com relatórios pequenos, gravar e abrir ficam iguais. Compactação de 7–8× nos relatórios reais. A migração leva de 0,2 a 6,5 s, uma vez, em segundo plano.

**Ajustes da aprovação (16/12/2026):** registro de remoções durável e independente do índice (`removed.json`), com a regra `lostAt` quando ele também se perde; conflitos de id marcados e recusados na verificação da quarentena; documentação de quando `scan-snapshots.json` fica intacto; migração incremental registrada como otimização futura. Só os testes e as mutações da F5 foram repetidos; os benchmarks não.

**Execuções descartadas:** a primeira execução de `tests/scan-store.test.js` teve 3 falhas. Uma era real e foi corrigida: dois relatórios com o mesmo id **dentro** de `scan-snapshots.json` eram ambos candidatos à cópia (agora vale o primeiro). As outras duas eram dos próprios testes: um `.bak` do índice esperado como ausente e arrays vindos da VM comparados por protótipo. Na validação dos ajustes, uma execução completa teve 1 falha em `tests/audit-log.test.js` (F3, código do log sem mudança): sob carga, o processo filho foi encerrado antes de confirmar qualquer entrada e o teste comparava com `slice(-0)`, que devolve o log inteiro. Corrigido só o teste; passou 5 vezes isolado, a suíte completa passou (274/274) e a mutação A1 continua pega.

**Diferenças visuais:** nenhuma.

**Riscos e limitações:**
- Um relatório danificado só é descoberto ao ser aberto (a lista não descompacta tudo); até lá aparece como disponível. O estado de danificado não é gravado: ao reabrir o app, ele é detectado de novo na abertura.
- Se o índice, o `removed.json` e os dois `.bak` ficarem ilegíveis ao mesmo tempo, relatórios do arquivo antigo anteriores à perda não são importados (ficam em `scan-snapshots.json`, intactos). O registro guarda até 1.000 remoções; além disso valem `clearedAt` e a retenção.
- Um conflito de id não é resolvido sozinho: o relatório continua sem servir para a quarentena. Como o próximo scan tem outro id, só o relatório em conflito é afetado.
- A comparação com `clearedAt` usa a data do relatório: um relógio muito atrasado na 1.14.1 pode fazer um scan feito depois da limpeza não ser importado (ele continua em `scan-snapshots.json`).
- Um "Limpar histórico" feito na 1.14.1 não alcança `scans/` (limitação aceita em A4, documentada no README).
- A migração de um arquivo antigo muito grande (265 MB no teste) usa até cerca de 850 MB uma vez e atrasa a aba Histórico até terminar (aceito na aprovação). **Otimização futura:** migração incremental (ler `scan-snapshots.json` em fluxo, um relatório por vez, e liberar o histórico à medida que cada um é copiado).
- A taxa de compactação dos sintéticos grandes é inflada; SSD e cache frio não medidos.

#### F6 — Hard links e versionamento da medição (🟢 Validado em 16/12/2026)

- **Identificação** (`src/scanner/hardlinks.js`, sem dependências):
  - só arquivos cujo `lstat` informa `nlink > 1` entram no livro; custo e memória acompanham os arquivos com hard links, não o tamanho do scan;
  - identidade = volume (`dev`) + número do arquivo (`ino`), comparada pelo **valor exato**. Um inteiro até `Number.MAX_SAFE_INTEGER` (2^53 − 1) chega do `lstat` comum sem perda, e um maior sempre chega acima desse limite; então um `Number` até o limite é o id exato e, acima dele, o id é relido com `lstat({ bigint: true })`. O mesmo id é sempre do mesmo tipo (Number até o limite, BigInt acima), sem conversão com perda;
  - **sem deduplicação** quando a identidade não é confiável: volume que não é NTFS (ReFS tem ids de 128 bits que o Node trunca; FAT, exFAT e rede não têm id estável), sistema de arquivos desconhecido, id 0 ou não inteiro, falha do `lstat` BigInt, arquivo alterado entre as duas leituras (tamanho ou `nlink` diferentes) ou com outro tamanho no segundo link (alterado durante o scan). Nesses casos cada caminho conta, como na v1, e o motivo fica contado no relatório;
  - links simbólicos, junctions e outros pontos de reparse continuam **não seguidos**;
  - o tipo de volume vem do `fileSystem` que o app já lê de `Win32_LogicalDisk`.
- **Semântica** (`measurementVersion: 2`, `result.measurement`):
  - `logicalBytes`: soma de todos os caminhos encontrados (igual a `mappedBytes`, que **mantém o significado da v1**);
  - `uniqueBytesStatus`: `exact` (todo caminho com hard links teve identidade confiável), `partial` (algum contou por caminho: identidade indisponível, arquivo alterado ou bytes somados pela revalidação elevada) ou `notDeduplicated` (volume sem identidade confiável). A leitura (`codes.hardLinkMeasurement`) recalcula pelos contadores e fica com o pior dos dois. Um total `partial` aparece como **"Bytes únicos (parcial)"**, com a nota de quantos caminhos contaram sem identificação e de que o valor pode estar acima do real; `notDeduplicated` não mostra bytes únicos. Só totais `exact` entram na comparação de bytes únicos;
  - `uniqueBytes`: cada arquivo uma vez dentro do escopo; um arquivo com links fora do escopo conta uma vez, no escopo;
  - `hardLinkBytesExcluded`: bytes contados mais de uma vez por hard links. **Nunca** apresentado como espaço liberado, recuperável ou redução;
  - `allocatedBytes: null` e `allocatedBytesStatus: "notMeasured"`: o motor Node não mede alocação e nada é estimado (fica para o motor nativo, 1.18);
  - `folderAttribution: "smallestPath"`; `hardLinks`: confiabilidade, motivo, caminhos com links, identidades compartilhadas, identidades com links fora do escopo, identidades indisponíveis ou alteradas, identidades guardadas, pastas com débito e leituras BigInt.
- **Atribuição por pasta:**
  - os bytes de um arquivo com vários links no escopo ficam com o link de **menor caminho normalizado** (a mesma chave de caminho da quarentena: minúsculas, comparação ordinal);
  - **desempate determinístico:** caminhos diferentes com a mesma chave (nomes que só diferem em maiúsculas, possíveis em pastas com diferenciação de maiúsculas) são ordenados pelo caminho como escrito, também em ordem ordinal (`A` antes de `a`);
  - os débitos ficam pelo **caminho exato** da pasta (normalizado, maiúsculas preservadas), então duas pastas com a mesma chave nunca dividem débitos;
  - o vencedor é mantido de forma incremental, guardando por identidade só a chave da pasta (compartilhada pelos arquivos da pasta) e o nome em minúsculas; a comparação é feita caractere a caractere, sem montar caminhos;
  - quando aparece um caminho menor, o anterior passa a perdedor, então o resultado **não depende da ordem de enumeração**;
  - cada pasta no caminho de um link perdedor, até a raiz do scan, recebe um débito: `uniqueSize = size − débito`. `size` continua lógico;
  - `uniqueSize` aparece nas pastas grandes, nos candidatos de pasta, nos filhos resumidos e no resumo da raiz. A soma das raízes é igual a `uniqueBytes`;
  - significado: `uniqueSize` de uma pasta é o que pertence a ela por essa regra. Não é o que se liberaria apagando a pasta: apagar o link vencedor não libera nada enquanto o perdedor existir, e apagar uma pasta só com perdedores também não.
- **Interface:** o relatório do scan mostra tamanho lógico, bytes únicos e "contados mais de uma vez (hard links)", com a nota de que não são espaço liberável. Relatórios v1 mostram o tamanho lógico e "v1: hard links contados por caminho". Volume sem identidade confiável: "Hard links não identificados neste volume". Detalhe da pasta: quanto é dela e quanto ficou com outra pasta. A comparação entre scans continua com os tamanhos lógicos (equivalentes nas duas versões) e avisa quando o método mudou. Nada visual mudou além dessas linhas.
- **Versionamento:** relatórios sem `measurementVersion` (ou com valor inválido) são v1 e nunca são reinterpretados. `codes.compareMeasurement` diz se os métodos são iguais e se os bytes únicos são comparáveis (só v2 × v2 com identidade confiável nos dois). A revalidação elevada soma os bytes recuperados ao lógico e ao único (sem identidade, sem deduplicação) e os registra em `recheckedBytesWithoutIdentity`.
- **Segurança:** só medição. `linkedContent`, o bloqueio de mover arquivos com mais de um hard link, a proteção das pastas sincronizadas, a validação de identidade, a quarentena, as regras de detecção e a recuperação não mudaram (candidatos, pastas grandes e duplicados idênticos aos da 1.14.1 no mesmo fixture). A deduplicação contábil nunca autoriza excluir ou mover.
- **Testes** (`tests/hardlinks.test.js`, 16, com o scanner real num fixture em `tmp/`):
  - recontagem independente (`lstat` BigInt, sem código do DiskSnoop além da chave de caminho) dos totais e do tamanho único de **cada pasta** e dos filhos resumidos;
  - links na mesma pasta e em pastas diferentes; o vencedor lido depois do perdedor (`_Zeta` × `Alfa`, `a b` × `a`); caminhos com mais de 260 caracteres; nomes Unicode; junction (não seguida) e link simbólico de arquivo quando o Windows permite criá-lo;
  - scan parcial (`includedPaths`) com links fora do escopo: contam uma vez, e as raízes somam `uniqueBytes`;
  - **ids acima de 2^53 no scanner real** (pré-carregamento de teste que soma 2^60 aos ids: o `Number` sai arredondado e ids vizinhos colidem, o BigInt sai exato): totais e pastas iguais à recontagem;
  - volume não NTFS: nada deduplicado, motivo registrado;
  - mesma chave para caminhos diferentes: o mesmo vencedor e os mesmos débitos nas duas ordens, pastas `A` e `a` com débitos separados; o teste com o scanner real numa pasta com diferenciação de maiúsculas **é pulado nesta máquina** (o Windows exige elevação ou o recurso do WSL para ativá-la) e roda onde ela puder ser criada;
  - identificação incompleta: `partial` por identidade indisponível, alterada ou revalidação elevada, `notDeduplicated` sem identidade, status gravado que não pode melhorar o calculado, fora da comparação, e rótulo "parcial" na interface nos dois idiomas;
  - unidades: ids acima da precisão de `Number`, identidades inválidas, arquivo alterado entre as leituras e durante o scan, 60 ordens de enumeração com o mesmo resultado, a comparação sem montar caminhos contra a ordem da chave completa;
  - classificação, proteções, candidatos, pastas grandes e duplicados **iguais aos da 1.14.1 real** (scanner da tag) no mesmo fixture;
  - relatórios v1 (fixtures da 1.10 à 1.14.1) continuam v1 e com os números gravados; comparação v1 × v2, v2 × v2 e identidade não confiável; relatório v2 gravado e relido pelo armazenamento da F5 sem perder a medição; a correção de hard links nunca entra nos deltas da comparação.
- **Mutação:** 18/18 pegas (H1–H18). Na aprovação: sem desempate entre caminhos com a mesma chave, débitos juntados para pastas com a mesma chave, identificação parcial mostrada como exata, scanner informando todo total como exato. As 14 anteriores: id arredondado aceito como exato, primeiro link encontrado ficando com os bytes, arquivo alterado deduplicado, volume não confiável deduplicado, BigInt não conferido com o primeiro `lstat`, qualquer sistema de arquivos aceito, scanner sem procurar hard links, bytes únicos iguais aos lógicos, pastas sem tamanho único, relatório sem versão lido como v2, únicos comparados sem identidade confiável, `mappedBytes` deixando de ser lógico, scanner sem ler ids BigInt, separador ordenado antes dos outros caracteres.
- **Suíte:** 290/290 (1 teste pulado, explicado acima) depois dos ajustes da aprovação; ESLint sem problemas novos; knip limpo; sintaxe OK (60 arquivos); Playwright 5/5; pacote montado em `tmp/` e verificado (41 arquivos, `hardlinks.js` incluído e agora exigido); hashes de `release/` conferidos.
- **Desempenho** ([`docs/benchmarks/2026-12-16-f6.md`](benchmarks/2026-12-16-f6.md), scanner da F5 × F6 alternados na mesma sessão):
  - **precisão exata no corpus:** 1.867.502.209 bytes únicos e 171.929.510 contados mais de uma vez, iguais à recontagem da F1;
  - corpus: tempo −0,2%, CPU −1,7%, pico do working set +0,1% (132,0 → 132,1 MB), heap +3,2%, 300 identidades guardadas;
  - `C:\Windows`: 35.388 identidades (83.852 caminhos, 9,79 GB contados mais de uma vez), tempo +1 a +4%, CPU +2 a +6%, **pico do working set +28 a +32 MB (cerca de +30%)**, heap retido +7,5 MB (cerca de 215 B por identidade, débitos incluídos);
  - **meta de ≤ 5% de memória:** atingida no corpus, **não atingida em `C:\Windows`**. **Decisão (16/12/2026): manter a precisão e aceitar o aumento**, sem limite artificial de identidades e mantendo a contabilização por pasta. A otimização do consumo fica para a 1.16.0 e o planejamento do motor nativo (abaixo).
  - Otimizações sem mudar resultado: BigInt só acima de 2^53 (a primeira versão, com BigInt em todo arquivo com links, levava o pico do corpus de 132 para 161 MB) e chaves de pasta compartilhadas com comparação sem montar caminhos.
- **Diferenças visuais:** três linhas no "Relatório do scan" da Visão geral (tamanho lógico, bytes únicos, contados mais de uma vez), uma frase na nota abaixo dele e na comparação entre scans quando os métodos diferem, e um aviso no detalhe da pasta quando parte dela pertence a outra pasta. Sem mudança de estilo.

**Ajustes da aprovação (16/12/2026):** desempate determinístico e débitos pelo caminho exato; `uniqueBytesStatus` e o rótulo "parcial"; registro da otimização de memória na 1.16.0 e no motor nativo. Os benchmarks da F6 não foram repetidos: os ajustes não mudam o que é guardado por identidade (o nome original substituiu o nome em minúsculas e a pasta como escrita é a string que o scanner já tinha) e só acrescentam uma normalização por débito. Só os testes, as mutações, o lint, o knip e o Playwright foram repetidos.

**Execuções descartadas:**
- Na primeira execução dos testes, 3 falhas eram dos próprios testes e foram corrigidas neles:
  - a expectativa de "Mesma" estava errada (ela também tem o menor caminho do temporário e do arquivo Unicode, como a recontagem mostrou);
  - `legacySource()` foi usado sem `.dir`;
  - a verificação do texto do renderer cobria código demais.
- A primeira execução da mutação falhou na cópia sem `node_modules`. Corrigido em `bench/lib/common.js`: o executável do Electron passa a ser encontrado pelo pacote `electron`.
- Na primeira medição isolada do livro, o script ainda usava a interface antiga e deu 0 pastas com débito. Foi corrigido e medido de novo.
- Na validação dos ajustes, a primeira execução completa teve 1 falha no ciclo 1.14.1 ↔ 1.15 da F5 (`tests/scan-store.test.js`, código da F5 sem mudança). A mensagem dessa execução se perdeu; o teste levou 36 s, o que bate com o prazo de 30 s da espera pelo salvamento, que depende de PowerShell (inventário, pastas sincronizadas e lista de unidades) e fica mais lenta com a suíte inteira em paralelo. A causa não foi confirmada: a falha não se repetiu em mais 1 execução completa e 3 execuções concorrentes. O prazo do teste passou para 90 s (o limite do teste é 180 s) e a mensagem agora mostra o histórico encontrado. Depois disso: 289/290 (1 pulado).

**Riscos e limitações:**
- **Memória em pastas com muitos hard links:** cerca de 215 B retidos por arquivo com links e pico cerca de 4 vezes maior (+30 MB em `C:\Windows`). Um volume inteiro do sistema pode ter algumas centenas de milhares desses arquivos.
- `uniqueSize` de uma pasta não é espaço recuperável (ver acima). A interface diz isso, mas o número pode ser mal lido fora dela (JSON exportado).
- A regra do menor caminho é estável para o mesmo escopo; escopos diferentes (`includedPaths`) podem atribuir o mesmo arquivo a pastas diferentes. Os totais continuam consistentes em cada escopo.
- Um link criado ou removido durante o scan pode ser contado como caminho próprio (mesma regra de arquivo alterado; o total fica `partial` quando o tamanho mudou).
- O desempate entre caminhos com a mesma chave não foi exercitado com o scanner real nesta máquina (pasta com diferenciação de maiúsculas indisponível sem elevação); está coberto pelo livro com os mesmos dados e por mutação.
- A identificação vale só para NTFS informado pelo Windows. ReFS, FAT, exFAT e rede contam por caminho (v2 com `identityReliable: false`).
- O tipo de volume vem da lista de unidades que o renderer envia (validada pelo `ipc-guard`). Um valor errado afeta só a medição, nunca proteções.
- Cache frio e SSD não medidos.

#### F8 — Modularização inicial e lit-html (🟢 Validado em 17/12/2026)

- **Arquitetura:** lit-html 3.3.3 (dependência de desenvolvimento: vai inteiro no bundle do esbuild, com o aviso de licença BSD-3-Clause no fim do bundle). Configurações, Histórico e Atualização ficam em `src/renderer/tabs/` (render, dados e ações separados; `createUpdateController` concentra o fluxo de atualização). As outras 7 abas continuam legadas.
- **Shell persistente:** o `appShell()` foi substituído por um shell montado uma vez por tela, com slots (cabeçalho, barra lateral, conteúdo, prévia, diálogo, aviso). Cada slot só é regravado quando seu HTML muda. A raiz `div.tab-root[data-i18n-managed]` da aba migrada é criada ao entrar na aba e desmontada ao sair. Estado único em `renderer.js` e delegação de eventos mantidas.
- **i18n:** chaves diretas (94 novas, pt-BR/en-US em paridade), dados como bindings de texto em `<bdi translate="no">`, sem `unsafeHTML`. O tradutor legado pula `[data-i18n-managed]`. aria-labels e títulos traduzidos.
- **renderer.js:** 5.922 → 5.128 linhas (980 removidas, 186 adicionadas); módulos novos: 1.134 linhas.
- **Relatório:** [`benchmarks/2026-12-17-f8.md`](benchmarks/2026-12-17-f8.md).
- **Evidência (benchmark `bench/tabs-bench.js`, F7 `28cd66f` × F8, 15 rodadas):** render sem mudanças recria 0 elementos (antes: 203 / 1.505 / 434) e mantém 100% dos elementos; tempo de main thread 7,1 → 3,8 ms (Configurações), 59,7 → 8,7 ms (Histórico), 11,1 → 3,9 ms (Atualização). Download de atualização: 12.046 → 25 elementos adicionados, barra lateral mantida. Navegação 135,8 → 126,0 ms. Heap +0,23 MB; listeners sem crescimento após 300 renders. Bundle 338 → 360 KB. **84/84 capturas idênticas byte a byte** (5 temas × 2 idiomas, topo e roladas). Formatadores `Intl` passaram a ser reutilizados por idioma (mesma saída).
- **Validação:** `npm test` 304 passam, 1 pulado; Playwright 10/10 em desenvolvimento e no `win-unpacked` (`tmp/bench/f8-release`, `verify-package` OK, mesma lista de arquivos da F6); mutações I1–I8 e L1–L4 12/12; duas mutações de render incremental pegas pelo Playwright; lint sem problemas novos; hashes do `release/` 5 OK. GitHub simulado no processo principal, nenhuma release real.
- **Validações da aprovação (17/12/2026):**
  - **knip:** 6 exports sem uso, todos dos módulos da F8, deixaram de ser exportados (o limite de 60 da colisão de cor passou a ser testado pelo comportamento, 59 avisa e 61 não). knip limpo.
  - **Portable real** (`tmp/bench/f8-portable/DiskSnoop-Portable-1.14.1-x64.exe`, 82,9 MB, `verify-package` OK, `SHA256SUMS.txt` gerado na pasta separada): `bench/portable-check.js` abre o executável com `--user-data-dir` isolado e `--remote-debugging-port` e conduz a página pelo CDP. **15/15:** userData isolado; CSP recusa `eval`, `new Function` e script inline, sem `require`/`process`; scan real de uma fixture; as 3 abas com a raiz lit-html, o shell mantido e render sem mudanças sem nenhuma mutação; modo Portable na Atualização; instância única (a segunda execução sai e a janela continua uma); idioma, tema, histórico e snapshot mantidos após reiniciar; relatório do histórico carrega; nenhum erro de console.
- **Limitações:** o fluxo de download da atualização no Portable foi testado com `PORTABLE_EXECUTABLE_DIR` (desenvolvimento e `win-unpacked`), não no executável Portable, cujo processo principal não pode ser instrumentado; uma corrida de 32 ms do teste i18n da F7 (busca → troca de aba) foi corrigida no teste, não no app.
- **Diferenças intencionais:** aria-labels e títulos agora traduzidos em en-US; título padrão "What's new" nas notas; notas remotas não traduzidas; o cartão de detalhes técnicos mantém aberto/fechado entre renders.

#### F7 — Tradução restrita aos textos da interface (🟢 Validado em 17/12/2026)

Problema confirmado no estudo exploratório: o tradutor de texto renderizado (dicionário pt → en aplicado ao DOM em en-US) também traduzia dados. Uma sondagem com o app real, antes da mudança, encontrou **33 textos de dados alterados** nas dez abas em en-US. Por exemplo:
- uma pasta "Histórico" virava "History", e um arquivo "Quarentena" virava "Quarantine";
- "Backup quarentena" virava "Backup quarantine", e "Disco antigo" virava "Drive antigo";
- caminhos inteiros terminados nesses nomes eram alterados.

- **Estratégia de separação:**
  - **Textos da interface:** os escritos nos templates continuam passando pelo tradutor, com o mesmo dicionário e as mesmas regras; nenhuma frase da interface deixou de ser traduzida.
  - **Dados:** nomes de arquivos e pastas, caminhos, rótulos de unidades, nomes de aplicativos, registros da quarentena, pastas incluídas e ignoradas, mensagens de erro do sistema e mensagens já localizadas são marcados com o atributo HTML padrão `translate="no"`. O tradutor pula o elemento marcado, seus descendentes e os atributos deles. Nenhum dado é traduzido automaticamente, em nenhum idioma.
  - **Frases que misturam texto e dado** ("Origem: <caminho>", "Quarentena criada em <pasta>.", "O nome lembra <app>…", a linha de cada scan no Histórico, notificações e diálogos com caminhos ou erros) passaram a ser **chaves de mensagem** (19 novas, nos dois idiomas, com o mesmo texto em inglês que o dicionário produzia). O dado entra como parâmetro protegido.
- **Helpers** (`src/renderer/i18n.js`, sem dependências):
  - `dataHtml(valor)`: `<bdi translate="no">` com escape. O `<bdi>` também isola nomes da direita para a esquerda.
  - `formatHtml(idioma, chave, params)`: escapa o texto da mensagem e insere cada parâmetro com `dataHtml`.
  - `translateTree(idioma, raiz)`: o tradutor, com percurso e seletores nativos.
  - No renderer:
    - `KEEP` (`translate="no"`) marca elementos cujo conteúdo é dado;
    - `tHtml(chave, params)` monta mensagens com dados protegidos;
    - `localizedToast` e a opção `localized` dos diálogos marcam mensagens já montadas com `t()`, que podem conter caminhos ou erros do sistema.
  - Tudo continua passando por `escapeHtml`: nenhum dado é inserido sem escape, e os testes cobrem marcação HTML no nome e no texto da mensagem.
- **Códigos canônicos (F4):** os erros estruturados chegam já localizados pelo processo principal (`error.<código>`) e são exibidos como mensagem localizada, sem passar pelo dicionário. Nenhum código, estado interno ou chave de mensagem aparece na tela; os testes verificam isso nas dez abas, nos dois idiomas.
- **Cobertura:**
  - **Visão geral:** achados importantes e lista de inacessíveis.
  - **Pastas:** árvore, com rótulos e dicas de nome; detalhe da pasta e seus filhos.
  - **Arquivos:** lista e detalhe.
  - **Candidatos:** lista, detalhe, simulação e rótulo de seleção.
  - **Duplicados:** grupos e cópias.
  - **Sobras:** lista, detalhe e nome de app parecido.
  - **Quarentena:** lista, origem, local na quarentena e histórico de ações.
  - **Histórico:** linha de cada scan.
  - **Atualização:** pasta de dados.
  - **Configurações:** local da quarentena, pastas incluídas e ignoradas, dados do app, log de auditoria e lista de ignorados.
  - **Fora das abas:**
    - tela de discos (rótulo da unidade) e progresso do scan (caminho atual);
    - navegador de conteúdo (caminho, migalhas, nomes e erros de medição);
    - notificações e diálogos de falha ao mover.
  - Inicialização, atualização, avisos de segurança e estados vazios não exibem dados do usuário e continuam traduzidos como antes.
- **Testes:**
  - **Playwright** (`tests/e2e/i18n-data.spec.js`, 2 testes): scan real de uma fixture isolada com 22 nomes:
    - "Histórico", "Quarentena", "Configurações", "Duplicados", "Arquivos", "Atualização";
    - entradas e padrões do dicionário;
    - "Settings", "History", "Files";
    - Unicode, `& ' # ( ) [ ] { } %20` e um "Tom &amp;amp; Jerry" literal.

    Os arquivos grandes são esparsos (tamanho lógico sem ocupar o disco). Os nomes aparecem como pasta grande, arquivo grande, candidato, duplicado, sobra (`AppData\Local`), item na quarentena e pasta incluída ou ignorada. O teste percorre as dez abas (com o painel de detalhe aberto e as seções de Configurações) em pt-BR, troca o idioma pela interface e percorre de novo em en-US. Verificações:
    - os dados exibidos são idênticos, caractere a caractere, nos dois idiomas;
    - cada nome aparece intacto onde é listado;
    - o relatório salvo e `quarantine.json` não mudam com a troca de idioma;
    - o texto da interface (sem os dados) em en-US não tem mais "Histórico", "Quarentena", "Duplicados" nem "Arquivos";
    - a busca encontra pelos valores originais ("Configurações", "History", "Arquivos", "Files");
    - "Copiar caminho" copia o caminho original (a área de transferência é interceptada no processo principal, sem tocar a do usuário);
    - o navegador de conteúdo e o diálogo de ignorados mostram os caminhos originais;
    - nenhum código ou chave aparece.

    O segundo teste cobre o `translateTree` no DOM real, incluindo uma tentativa de injeção no parâmetro.
  - **Unitários** (`tests/i18n-data.test.js`, 7 testes):
    - paridade de chaves e de parâmetros entre pt-BR e en-US;
    - toda chave literal usada pelo renderer existe nos dois idiomas;
    - escape no `formatHtml` e no `dataHtml`;
    - texto em inglês igual ao do dicionário nas frases convertidas;
    - regra estática que exige `KEEP` em todo elemento que mostra nome ou caminho;
    - `translateTree` num DOM mínimo.
  - **Mutações:** I1–I8, 8/8 detectadas.
- **Visual e desempenho** ([`benchmarks/2026-12-17-f7.md`](benchmarks/2026-12-17-f7.md)), medidos contra a F6 na mesma sessão:
  - **Capturas:** 80 de 100 idênticas. As 20 diferentes (Quarentena e Histórico) têm três causas:
    - dados da execução, como na F2;
    - a correção intencional de "livre" para "free" na linha do Histórico em inglês;
    - antialiasing de subpixel nas linhas com `<bdi>`, sem deslocamento de layout.
  - **Tradução:** de 0,3 a 1,6 ms por aba, igual à da F6 dentro da resolução de 0,1 ms.
  - **Render:** sem mudança além do ruído (soma das abas: 79,4 → 79,8 ms em pt-BR e 107,8 → 102,4 ms em en-US).
- **Diferenças intencionais:**
  - "Drive D: · 2s · **free** …" no Histórico em inglês (antes "livre");
  - registros sem origem mostram "Origin: Not recorded" / "Origem: Não registrada" (antes "Origin: Origem não registrada" em inglês e "Origem: Origem não registrada" em português).
- **Impacto na migração para lit-html (F8):**
  - Os pontos de dados ficam explícitos nos templates (`KEEP`, `dataHtml`, `tHtml`) e viram, um a um:
    - `<span translate="no">${item.name}</span>`, com o escape automático do lit-html;
    - uma função de template para mensagens com dados, reusando a divisão de `formatHtml`. Na F8, `tHtml` não deve virar `unsafeHTML`.
  - As abas migradas devem usar só `t()`. O tradutor de texto renderizado não deve rodar dentro de regiões do lit-html: ele altera nós que o lit-html controla. A F8 deve excluir esses contêineres do `translateTree` com um marcador próprio, e não com `translate="no"`, que significa "dado".
  - A remoção do dicionário continua na 2.0.
- **Arquivos:**
  - `src/renderer/i18n.js`, `src/renderer/renderer.js`, `src/renderer/i18n/pt-BR.json`, `src/renderer/i18n/en-US.json`;
  - `tests/i18n-data.test.js`, `tests/e2e/i18n-data.spec.js`;
  - `scripts/mutation-check.js`, `bench/app-bench.js` (`--ui-only`, `--translation`);
  - `bench/README.md`, `README.md`, `README.en.md`;
  - `docs/benchmarks/2026-12-17-f7.md` e `docs/benchmarks/data/f7-1.15.0.json`.
- **Nenhuma mudança** em formatos de persistência, regras de classificação ou de segurança, versão oficial ou dependências.
**Ajustes da aprovação (17/12/2026):** "Origem não registrada" sem repetição; verificação do texto de "Tirar dúvida" (sem dado traduzido; teste Playwright acrescentado); EXCLUIR e APAGAR mantidos. Só os testes de i18n e o Playwright da F7 foram repetidos.

- **Validação:**
  - `npm test`: 297 testes, 296 passam, 1 pulado (o mesmo da F6);
  - Playwright: 7/7, os 5 testes existentes e os 2 novos;
  - lint sem problemas novos, knip limpo, mutações I1–I8 8/8;
  - hashes do `release/` da v1.14.1 conferidos (5 OK).
- **Execuções descartadas:**
  - A primeira versão do `translateTree` traduzia também `aria-label` e usava um filtro em JavaScript, com custo de até 0,8 ms a mais por aba; foi substituída e medida de novo.
  - A primeira execução completa do `npm test` falhou em `tests/system-language.test.js`: o renderer roda ali numa VM com um `document` simulado, e a raiz não tem `ownerDocument`. O `translateTree` passou a usar o `document` da página nesse caso, como o percurso da 1.14.1.

**Riscos e limitações:**
- Textos da interface que ainda estão em português nos templates continuam dependendo do dicionário: 511 frases exatas e 111 padrões, com o custo de `new RegExp` por texto. A otimização geral fica para a 1.16.0, e a remoção do dicionário para a 2.0.
- A proteção depende de cada template marcar seus dados. A regra estática cobre os elementos que mostram `name`, `path`, `originalPath`, `quarantinePath` e `label`. Um dado novo com outro nome de campo precisa ser marcado à mão, e a revisão da F8 deve conferir isso.
- O texto copiado em "Tirar dúvida" foi verificado na finalização. Os caminhos entram sem tradução, e os campos que passam pelo dicionário (categoria, motivo, segurança, orientação e confiança) são textos fixos da interface. O único com dado, "O nome lembra {app}", já chega localizado pelo `t()` e não casa com nenhum padrão. O Playwright copia o texto em en-US para um candidato, uma pasta, um duplicado e uma sobra com nomes da fixture e confere os caminhos originais. Nenhuma correção de código foi necessária.
- `aria-label` com texto fixo em português continua sem tradução, como na 1.14.1. Traduzi-los pelo dicionário custava até 0,8 ms por aba e ficou para a migração para `t()`.
- As palavras de confirmação "EXCLUIR"/"APAGAR" continuam em português em inglês. Não são dados, mas mudá-las altera um fluxo de segurança e está fora do escopo da F7.
- O Playwright verifica a área visível e os painéis abertos pelo teste. Conteúdo abaixo da dobra e a correspondência com apps instalados ("O nome lembra …", depende dos apps da máquina) foram verificados por teste unitário e revisão, não pela execução real.

#### F9 — Consolidação (🟢 Validado em 17/12/2026)

Sem funcionalidades novas. Relatório consolidado: [`RELATORIO-1.15.0.md`](RELATORIO-1.15.0.md). Benchmarks: [`benchmarks/2026-12-17-f9.md`](benchmarks/2026-12-17-f9.md). Arquitetura: [`ARQUITETURA.md`](ARQUITETURA.md). Assinatura digital (A1, só documentação): [`ASSINATURA-DIGITAL.md`](ASSINATURA-DIGITAL.md). Notas da versão (pt e en): [`release-notes/GitHub-Release-v1.15.0.md`](release-notes/GitHub-Release-v1.15.0.md).

- **Revisão integrada** (durabilidade × snapshots, códigos × registros antigos, recuperação da quarentena, hard links, abas legadas × lit-html, i18n): nenhuma regressão encontrada no app. Achado antigo, igual na 1.14.1: cancelar entre gravar o snapshot e a entrada do histórico deixa um snapshot sem entrada no histórico (só ocupa espaço; não afeta outros dados).
- **Benchmarks** com a 1.14.1 da tag na mesma sessão: boot −0,26 a −0,37 s (espera mínima removida na F3); memória e CPU dentro da variação; scanner igual; DOM recriado nas 3 abas migradas de 203–1.345 para 0. Snapshots (F5), precisão e `C:\Windows` (F6) e gravações (F3) reutilizados, com o código conferido sem mudança. A meta de memória da F6 em `C:\Windows` continua **não atingida** (decisão aprovada). Cache frio não medido.
- **Compatibilidade:**
  - matriz 1.10.0 a 1.14.1 lida pelo app candidato igual à referência da 1.14.1: 6 relatórios, histórico e 12 registros da quarentena;
  - ciclo real 1.14.1 → 1.15 → 1.14.1 → 1.15 com os dois apps e o mesmo perfil: 27/27 (`bench/compat-cycle.js`);
  - atualização 1.14.1 Portable → 1.15.0 pelo GitHub simulado, com o Portable 1.15.0 real e o SHA-256 conferido: a versão baixada abre com os mesmos dados.
- **Testes:** `npm test` 307 + 1 pulado (pasta com diferenciação de maiúsculas, exige elevação), 0 falhas; mutações 78/78; Playwright 10/10 em desenvolvimento e 10/10 no empacotado; ESLint 0 novos; knip, `check` e `verify-package` OK.
- **Builds candidatos** em `tmp/bench/f9-release` (versão 1.15.0 só como metadado temporário do build, `-c.extraMetadata.version`; o `package.json` continua 1.14.1): `release-checksums verify` e `verify-package` OK; Portable real 16/16 (`bench/portable-check.js`). Builds oficiais em `release/` intactos (hash conferido).
- **Correções da F9** (testes, ferramentas e conteúdo; nenhuma no código do app):
  - `safety-integration.test.js` usava `git ls-tree` relativo à pasta atual e falhava na cópia da verificação de mutações (`--full-tree`);
  - a mutação A2 era equivalente (só mudava o laço) e sobreviveu; passou a mudar também o arquivo removido e é pega;
  - o check de modo do `portable-check` lia o texto das notas; passou a ler a linha Modo do app;
  - o reinício do `portable-check` fecha a janela como um usuário, em vez de matar o processo;
  - entrada 1.15.0 do `local-changelog.js` (exigida por teste quando a versão mudar).
- **Finalização (17/12/2026):**
  - versão 1.15.0 em `package.json` e `package-lock.json`. Executável, Setup e Portable com versão de arquivo e de produto 1.15.0; `app.asar`, interface e changelog embutido também em 1.15.0;
  - artefatos oficiais da 1.14.1 movidos, com hashes conferidos, para `release/archive-v1.14.1/`;
  - builds oficiais em `release/`: Setup 5ce2ed8974796abf861aad2906fbc5a14b5346e4b8b18cd1318788900f4450f4; Portable 580fb56dfe356a74517d2f87b4508392bd27b36a147a41f9e45d2df60cf4fda1 (SHA-256);
  - `release-checksums verify` e `verify-package` OK; lint 0 novos; knip e `check` OK; Playwright 10/10 em desenvolvimento e 10/10 no `win-unpacked` oficial; `portable-check` 16/16 no Portable oficial;
  - `npm test`: 307 + 1 pulado, 0 falhas. Numa rodada anterior, com o `TEMP` no HD, o teste do ciclo F5 com o código da tag falhou uma vez depois de 96 s. Não se repetiu em 3 rodadas seguintes (suíte completa e o arquivo duas vezes com o `TEMP` no HD) e fica registrado como intermitente;
  - durante o build, o C: perdeu cerca de 1,7 MB no pico, com `TEMP`/`TMP` em D: só para esses processos.
- **Pendente do mantenedor** (nada marcado como feito): instalação do Setup 1.15.0 em máquina limpa ou VM; atualização real pelo instalador depois da publicação; rechecagem elevada com UAC; conferência visual manual; primeira execução do CI ampliado no GitHub; push, merge, tag e publicação.

### 3. Decisões aprovadas (14/12/2026)

| # | Decisão |
|---|---|
| A1 | **Assinatura digital:** nesta versão, apenas a documentação do processo. Nenhum serviço contratado, nenhum custo. |
| A2 | **Inicialização:** a espera mínima artificial (420–900 ms) é removida. A animação continua quando houver tempo para exibi-la, sem atrasar a abertura. |
| A3 | **Log de auditoria:** 5 MB por arquivo, no máximo 5 arquivos **incluindo o ativo** (cerca de 25 MB). A política de retenção é documentada no README. |
| A4 | **Downgrade:** a 1.14.1 não precisa ver scans criados pela 1.15, mas **nenhum dado pode ser perdido** e os scans voltam a aparecer ao retornar para a 1.15. Sem gravação duplicada. |
| A5 | **Dependências:** `lit-html` (runtime); `esbuild`, `eslint`, `@eslint/js`, `@playwright/test` (desenvolvimento). Qualquer outra exige justificativa e aprovação. |

### 4. Requisitos por tema

**Compatibilidade e migração (F4, F5, F9)**
- Ciclo obrigatório validado de ponta a ponta: **1.14.1 → 1.15.0 → 1.14.1 → 1.15.0**, com o código real da tag `v1.14.1`.
- `quarantine.json` continua sendo um array. A 1.15 grava `v: 2`, `state` canônico e `statusAtWrite` (o `status` legado que ela mesma gravou), **mantendo** `status` em português derivado do `state` até a 2.0.
- **Reconciliação `status` × `state`:** a 1.14.1 pode mudar `status` sem atualizar `state`. Nenhum dos dois é considerado correto só por ser o mais novo.
  - `status === statusAtWrite`: o registro não foi tocado por versão antiga; vale o `state`.
  - `status` diferente e a transição é uma que a 1.14.1 faz legitimamente (em quarentena → restaurado, excluído, ausente; pendente → em quarentena; ausente → em quarentena): o `state` é recalculado a partir do `status` **e conferido contra o disco** pelas verificações de identidade já existentes.
  - Qualquer outro caso (valor desconhecido, transição impossível, disco contradizendo o registro): estado `conflict`. O registro é preservado sem alteração e **restaurar e excluir ficam bloqueados** até nova verificação. Nada é descartado.
- **Snapshots sem renomear o arquivo antigo:** `scan-snapshots.json` **não é renomeado nem apagado**. A 1.15 copia os scans para `scans/` e passa a gravar só lá. A 1.14.1 continua lendo (e gravando) o arquivo antigo. Ao voltar para a 1.15, os scans novos do arquivo antigo são importados uma única vez, identificados por id e hash do conteúdo registrados no índice.
- **Limpar histórico** na 1.15 apaga `scans/`, esvazia `scan-snapshots.json` (como a 1.14.1 já faz) e grava `clearedAt` no índice. Entradas antigas com data anterior a `clearedAt` nunca são reimportadas, mesmo que um arquivo antigo reapareça.
- Limitação aceita: um "Limpar histórico" feito **dentro da 1.14.1** não alcança os scans de `scans/`, que reaparecem ao voltar para a 1.15 (a 1.14.1 não os conhece). Documentar no README.

**Hard links (F6)**
- Deduplicação por `dev` + `ino` com valor exato para arquivos com `nlink > 1`: o `Number` do `lstat` comum quando é exato (até 2^53 − 1), `lstat` com `bigint` acima disso. *(Implementado na F6.)*
- **Atribuição estável:** os bytes de um arquivo com vários links ficam com o link de **menor caminho normalizado** (comparação ordinal, sem diferenciar maiúsculas) dentro do escopo do scan, decidido depois da enumeração. Não depende da ordem de leitura do NTFS.
- Três medidas distintas: **tamanho lógico** (soma de todos os links), **bytes únicos** (cada arquivo uma vez) e **espaço alocado**, que o motor Node não mede (fica `null` até o motor nativo).
- Os bytes excluídos por hard links **nunca** são apresentados como espaço liberado ou recuperável.
- Todas as proteções atuais continuam (`linkedContent` segue bloqueando mover).

**Durabilidade (F3)**
- `fsync` reduz a janela de perda, mas **não é garantia**: há cache do disco, controladoras e sistemas de arquivos que mentem. A recuperação continua obrigatória.
- Um `*.tmp` órfão só é removido quando o arquivo de destino existe, é válido e é mais novo. Se o destino estiver ausente ou ilegível e o tmp for válido, o tmp é **preservado** em `recovery/` e usado na reconciliação; nunca é apagado às cegas. *(Implementado na F3: destino ilegível → `Recovery/`; destino ausente → o tmp completo mais novo vira o arquivo, e os registros da quarentena passam pela reconciliação de sempre.)*
- Cenários obrigatórios: interrupção em cada etapa, disco cheio, falha de gravação e corrupção parcial (arquivo truncado).

**Modularização e lit-html (F8)**
- Os contêineres do lit-html **não são recriados** pelo `appShell()`: o shell passa a ser montado uma vez por tela, e só as regiões mudam.
- A migração precisa preservar foco, scroll e estado dos componentes e reduzir a reconstrução do DOM, medida contra a linha de base da F1. Trocar só a sintaxe dos templates **não é aceito**.

**Benchmarks e testes (todas as fases)**
- Medições com cache frio e quente são sempre separadas. O cache frio só é declarado validado quando o procedimento (VHDX desanexado) for executado de fato.
- Registrar tempo, CPU, memória e metodologia.
- Nada de arquivos grandes, capturas redundantes ou artefatos temporários no Git: as capturas de referência são regeneradas a partir da tag `v1.14.1` e só o manifesto é versionado.
- Tolerâncias visuais justificadas e documentadas.
- Testes por regex são substituídos aos poucos por testes de comportamento, sem perder cobertura.
- CSP, validação de IPC e todas as proteções da 1.14.1 são preservadas.

### 5. Problemas corrigidos (planejado)
Hard links contados várias vezes; tradução indevida de dados do usuário; enums e valores salvos em português; snapshots num único arquivo; versão repetida em 5 lugares; `toLocaleString("pt-BR")` fixo; espera artificial na abertura; log de auditoria sem rotação; `skippedPaths` sem limite; módulos compartilhados dentro de `renderer/`.

### 6. Riscos de regressão
Migração da quarentena (o mais grave); caminho do `index.html` validado pelo `ipc-guard` depois do bundler; testes que leem o código-fonte por regex ou em VM; caminhos de assets no asar; foco e scroll nas abas migradas; diferença visual entre o render antigo e o lit-html; boot com tela preta ao remover a espera.

### 7. Critérios de aceitação
- Linha de base da 1.14.1 publicada (F1).
- Smoke tests no CI.
- Capturas dentro da tolerância documentada nos 5 temas × 2 idiomas.
- Fixtures de dados da 1.10 à 1.14.1 carregam com os mesmos totais registrados na F1 (exceto as diferenças intencionais de medição, documentadas).
- Ciclo 1.14.1 → 1.15.0 → 1.14.1 → 1.15.0 sem perda de dados.
- Interrupção em cada etapa de migração sem perda de dados.

### 8. Linha de base (F1)
Relatório e metodologia em [`benchmarks/2026-12-14-baseline-1.14.1.md`](benchmarks/2026-12-14-baseline-1.14.1.md). Ferramentas em [`../bench/`](../bench/).


## 1.16.0 — Performance Update · ⚪ Planejado

1. **Objetivos:** reduzir tempo, CPU e RAM do scan em Node e da interface; criar o contrato de motor de varredura; **decidir sobre o motor nativo** com base em todos os critérios de D4.
2. **Problemas corrigidos:**
   - Progresso inventado e estimativa de tempo errada em scans parciais.
   - Piscar na busca.
   - `new RegExp` a cada texto traduzido (o tradutor percorre só o que não é dado desde a F7; o custo por texto da interface continua). Otimização geral do tradutor de texto renderizado: padrões compilados uma vez e menos textos ausentes do dicionário consultados, medindo contra [`benchmarks/2026-12-17-f7.md`](benchmarks/2026-12-17-f7.md).
   - Duplicados que só batem por nome.
   - IDs de pastas grandes que dependem da ordem da varredura.
   - **Memória da contabilização de hard links (F6):** cerca de 215 B retidos por arquivo com hard links e pico de memória cerca de 30 MB maior em `C:\Windows` (35 mil identidades; meta de 5% não atingida e aceita na F6). Otimizar sem perder precisão nem a contabilização por pasta: por exemplo, identidades e débitos em estruturas compactas (arrays tipados e índices de pasta em vez de strings), liberar a identidade quando todos os links já foram vistos e, no contrato de motor, deixar a agregação fora do processo de listagem. Medir contra os números de [`benchmarks/2026-12-16-f6.md`](benchmarks/2026-12-16-f6.md).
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
2. **Problemas corrigidos:** detecção precisa de placeholders de nuvem por atributos (nunca lidos), hard links por FileId, tamanho alocado, tipos de reparse point. **Memória dos hard links:** o livro de identidades da F6 roda no processo Node e custa cerca de 215 B por arquivo com links; no motor nativo, a deduplicação e a atribuição por pasta devem ficar no helper, com estruturas compactas, entregando ao JS só os totais e os débitos por pasta (mesma regra do menor caminho e mesmo desempate, para que os relatórios continuem comparáveis).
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
