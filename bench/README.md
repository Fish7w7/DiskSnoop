# Benchmarks do DiskSnoop

Ferramentas da linha de base de desempenho e compatibilidade criada na 1.15.0 (fase F1). O relatório da linha de base da 1.14.1 está em [`docs/benchmarks/2026-12-14-baseline-1.14.1.md`](../docs/benchmarks/2026-12-14-baseline-1.14.1.md).

## Garantias

- O código do aplicativo **não é modificado** para medir. O scanner roda sem alterações dentro de `lib/scanner-host.js`, que só lê o tempo de CPU e a memória do próprio processo. O app é aberto pelo Playwright exatamente como `npm start`.
- **Nenhum dado real do usuário é lido ou gravado.** O app sempre abre com `--user-data-dir` dentro de `tmp/bench/`. Antes de o DiskSnoop iniciar, um app Electron descartável confirma que a opção é respeitada, e o `userData` do app aberto é conferido de novo. Se algo divergir, a execução é abortada.
  - O Electron no Windows **ignora** a variável `APPDATA`. O primeiro desenho do harness usava essa variável, e o pré-voo abortou a execução antes de o DiskSnoop abrir.
- Tudo o que as ferramentas criam fica em `tmp/bench/` (dados) e `bench/out/` (resultados brutos e capturas). As duas pastas são ignoradas pelo Git. As ferramentas só apagam pastas que carregam o marcador `.disksnoop-bench`.
- As configurações de teste desligam a verificação e o download de atualizações: nada sai para a rede.

## Comandos

| Comando | O que faz | Duração aproximada (nesta máquina) |
|---|---|---|
| `node bench/scanner-bench.js --regenerate` | Gera o corpus sintético (`tmp/bench/corpus-s115-x1`, cerca de 2 GB) e mede o scanner: 1 aquecimento e 5 execuções | 2–3 min |
| `node bench/scanner-bench.js --target "C:\Windows" --label windows` | Mede o scanner numa pasta real, só leitura | 6 min |
| `node bench/app-bench.js` | Boot, memória e CPU por processo, render por aba e capturas. `--ui-only`: só scan no app, render e capturas. `--translation`: custo do tradutor por aba (percurso da 1.14.1 contra `translateTree`) | 6–10 min |
| `node bench/tabs-bench.js --app <pasta> --label <nome>` | Abas migradas para lit-html (F8): render da aba, render sem mudanças (tempo de main thread, mutações, elementos mantidos), atualizações parciais (checkbox, seção, download com progresso contra um GitHub simulado), navegação, memória após GC e capturas das 3 abas no topo e rolada. `--compare <base>,<nome>` compara as capturas pixel a pixel | 4–5 min por versão |
| `node bench/portable-check.js --exe <exe> --label <nome> [--mode Portable\|Setup]` | Valida um executável distribuível real (Portable ou o `DiskSnoop.exe` instalado pelo Setup) pelo CDP, com `--user-data-dir` isolado: CSP e isolamento, scan real de uma fixture, as 3 abas lit-html e o shell persistente, modo de build, instância única e persistência após reiniciar. Só encerra os processos que iniciou | 1–2 min |
| `node bench/legacy-fixtures.js generate` | Roda o scanner real de cada versão (v1.10.0 a v1.14.1) sobre o corpus e grava os snapshots em `tests/fixtures/legacy/scans/` | 1 min |
| `node bench/legacy-fixtures.js golden` | Abre o app com as fixtures antigas e registra o que ele lê (`tests/fixtures/legacy/golden-<versão>.json`) | 15 s |
| `node bench/write-cost.js` | Custo das gravações duráveis (F3) contra o método da 1.14.1, por arquivo | 1 min |
| `node bench/quarantine-normalize.js` | Normalização, migração e gravação dos registros da quarentena (F4) com 100 a 50.000 registros sintéticos | 1–2 min |
| `node bench/scan-storage.js` | Snapshots: `scan-snapshots.json` × `scans/` (F5). Gravar, abrir, histórico, índice, migração, disco e pico de memória (um processo por operação) com 5 e 20 relatórios de 40 a 10.000 candidatos | 8–10 min |
| `node bench/hardlinks-bench.js` | Hard links (F6): scanner antes da F6 (extraído de `--base`, padrão `8e4d2aa`) × atual, alternados, no corpus (ou `--target <pasta>`), com a precisão contra a recontagem do corpus; `--no-hash` sem o hash dos duplicados; `--ledger` mede a memória por identidade | 1–2 min no corpus; 5 min em `C:\Windows` com `--rounds 3` |
| `node bench/compare-app.js <base> <label>` | Compara dois resultados do `app-bench` (boot, memória e CPU por processo, scan no app, render das 10 abas) e as capturas, pixel a pixel (F9) | segundos |
| `node bench/compat-cycle.js [--update <exe>]` | Ciclo real 1.14.1 → candidata → 1.14.1 → candidata com o mesmo perfil isolado (worktree da tag em `--old`, padrão `tmp/bench/wt-1.14.1`). `--update`: a 1.14.1 em modo Portable atualiza para `<exe>` (Portable com versão 1.15.0, fora de `release/`) por um GitHub simulado, sem rede, e a versão baixada é aberta com os mesmos dados (F9) | 3 min |

Opções comuns: `--app <pasta>` mede outra cópia do código (por exemplo, um `git worktree` da tag `v1.14.1`), `--label <nome>` dá nome aos resultados, `--runs` e `--rounds` mudam o número de repetições.

Para comparar uma versão nova com a linha de base no **mesmo ambiente**:

```powershell
git worktree add tmp/bench/wt-1.14.1 v1.14.1
node bench/app-bench.js --app tmp/bench/wt-1.14.1 --label ref-1.14.1
node bench/app-bench.js --label candidata
```

O worktree fica dentro do repositório, então usa o mesmo `node_modules`.

## Metodologia

### Corpus sintético (`lib/corpus.js`)
- Determinístico: a mesma semente (`--seed`, padrão 115) e a mesma escala geram nomes, tamanhos, conteúdos, datas e links idênticos. A versão do gerador fica no manifesto.
- Conteúdo: projetos com `package.json`, `node_modules`, `dist`, `build` e `.cache`; downloads antigos e instaladores; logs e temporários; documentos e fotos; 3 grupos de duplicados acima de 50 MB; nomes Unicode; 40 níveis de aninhamento; caminhos acima de 260 caracteres; 300 arquivos com 2 a 4 hard links; e uma junction, que não deve ser seguida.
- Datas fixas entre 2023 e 2025, para as regras de "arquivo antigo" darem sempre o mesmo resultado.
- Depois de gerado, uma recontagem independente (`measureTree`), sem o scanner do DiskSnoop, grava o manifesto: arquivos, pastas, bytes lógicos, bytes únicos (`dev` + `ino`), arquivos com hard link e um hash da listagem.

### Scanner (`scanner-bench.js`)
- Roda com o runtime Node do Electron (`ELECTRON_RUN_AS_NODE`), como o app faz.
- Configurações padrão da 1.14.1, com as detecções de proteção dadas como confiáveis (o caso normal), sem apps instalados e sem pastas sincronizadas.
- **Tempo:** do envio de `start` até a mensagem `done` (inclui o hash dos duplicados).
- **CPU:** `process.resourceUsage()` do processo do scanner (usuário + sistema).
- **Memória:** pico do working set informado pelo Windows (`maxRSS`) e pico de heap amostrado a cada 50 ms.
- 1 aquecimento descartado e 5 execuções. São informados mediana, p90 (posto mais próximo: com 5 amostras, é o maior valor), mínimo e máximo.

### Aplicativo (`app-bench.js`)
- Janela com área de conteúdo fixa de 1366 × 800. O `devicePixelRatio` é registrado.
- **Boot:** do `launch` até a tela de boot ser trocada pela tela inicial ou pelo app (tempo total e `performance.now()` da página). São 5 aberturas sem relatório (tela de boas-vindas) e 5 com o relatório restaurado.
- **Memória e CPU:** `app.getAppMetrics()` (working set, pico e CPU de cada processo do Electron):
  - em repouso: 10 amostras a cada 500 ms;
  - durante o scan do corpus feito pelo próprio app: a cada 250 ms;
  - depois do scan: 10 amostras.
  - O processo do scanner não aparece nessas métricas e é medido pelo `scanner-bench.js`.
- **Render por aba:** do clique na aba até o DOM da aba estar no lugar (MutationObserver) e até dois quadros depois (pintura). Inclui as abas que consultam o processo principal (Quarentena e Atualização). Registra também o tamanho do DOM e o custo de um render sem nenhuma mudança (clique na aba que já está ativa), com quantos elementos ele recria. Desde a F2 o benchmark só interage pela interface (cliques), porque o bundle do renderer não expõe funções internas em `window`. A linha de base da F1 chamava `render()` e `startScan()` diretamente. Para comparar versões, gere as duas referências com o mesmo método (a 1.14.1 a partir de um worktree da tag, com `--app`). Uma rodada de aquecimento e 5 rodadas, nos dois idiomas, no tema claro.
- **Capturas:** 5 temas × 2 idiomas × 10 abas, com animações desligadas na captura. Duas combinações são capturadas de novo numa segunda abertura para medir o ruído (pixels diferentes entre duas capturas do mesmo código).
- **Render sem mudanças desde a F8:** Configurações, Histórico e Atualização não mudam o DOM quando nada mudou. Sem mutação em 1,5 s, `app-bench.js` registra `renderMs` nulo e 0 elementos recriados; o custo dessas abas é medido pelo `tabs-bench.js`.

### Abas migradas (`tabs-bench.js`)
- Perfil isolado em `tmp/bench/tabs-run`, o mesmo para todas as versões (a pasta de dados aparece em Configurações, e assim as capturas mostram o mesmo caminho). Uma execução por vez.
- **Render da aba:** o mesmo método do `app-bench.js`, sempre vindo de uma aba legada (Visão geral). 1 rodada de aquecimento e 15 contadas.
- **Render sem mudanças:** clique na aba ativa. Mede o tempo de main thread pelo CDP (`Performance.getMetrics`: script, estilo e layout), as mutações em `#app`, os elementos adicionados e removidos (com descendentes) e quantos elementos de antes continuam no documento. A marcação dos elementos fica fora da janela medida.
- **Atualizações parciais:** um checkbox de Configurações (gravado e renderizado), a troca de seção e um download de atualização inteiro (96 KB em 48 partes) contra o GitHub simulado de `bench/lib/fake-github.js` (nenhuma requisição sai da máquina; modo Portable).
- **Memória:** heap do renderer após dois `collectGarbage`, nós e listeners (`Memory.getDOMCounters`) e working set do processo, antes e depois de 300 renders e 20 ciclos de navegação.
- **Capturas:** as 3 abas no topo e roladas até o fim, 5 temas × 2 idiomas, mais as 6 outras seções de Configurações em pt-BR claro e en-US escuro (84 por versão), num perfil limpo.

### Cache frio
Não é medido automaticamente: exige montar e desmontar um VHDX, e isso pede privilégios de administrador. O procedimento manual está no relatório da linha de base. Enquanto não for executado, **todas as medições são com cache quente**.

## O que vai para o Git
Só o código de `bench/`, os relatórios em `docs/benchmarks/` (com um resumo em JSON) e as fixtures pequenas de `tests/fixtures/legacy/`. As capturas e os resultados brutos ficam fora: as capturas de referência são regeneradas a partir da tag `v1.14.1` no mesmo ambiente da comparação, o que também elimina diferenças entre máquinas.
