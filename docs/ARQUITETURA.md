# Arquitetura do DiskSnoop (1.16.0) e migração a partir da 1.14.1

Visão de conjunto do que a Foundation Update (1.15.0) mudou por dentro. Os detalhes de cada fase, com evidências, estão em [`ROADMAP.md`](ROADMAP.md); os dados guardados e o comportamento ao voltar para a 1.14.1 estão no [README](../README.md#dados-locais-e-log-de-auditoria).

## 1. Processos

| Processo | Código | Papel |
|---|---|---|
| Principal (Electron, Node) | `src/main/main.js` e módulos de `src/main/` | Janela, IPC validado (`ipc-guard.js`), arquivos de dados, quarentena, atualizações, instância única |
| Renderer (Chromium, `sandbox: true`, `contextIsolation`) | `src/renderer/` → `dist/renderer.bundle.js` | Interface; só fala com o principal pela API do `preload.js` (`window.diskScope`) |
| Scanner (processo filho) | `src/scanner/scanner.js` | Percorre o disco e devolve o relatório; não grava nada |
| Motor nativo (processo filho do scanner, 1.16.0) | `engine/` → `resources\engine\disksnoop-engine.exe` | Lista pastas e lê metadados, somente leitura. Opcional: sem ele, o scanner usa o `fs` do Node. Ver [`MOTOR-NATIVO.md`](MOTOR-NATIVO.md) |

O compartilhado entre principal e renderer fica em `src/shared/codes.js` (códigos canônicos) e em `src/renderer/candidate-space.js` (usado também pelo principal e pelo scanner).

## 2. Dados no `userData`

| Arquivo | Formato desde | Gravação |
|---|---|---|
| `settings.json` | 1.14.1 (`settingsVersion: 2`) | Durável (`durable-store.js`, F3): temporário + `fsync` + rename, com `.bak` |
| `history.json` | 1.14.1 | Durável |
| `quarantine.json` | **Formato 2 (F4)**: array, com `v: 2`, `state` canônico e `statusAtWrite`, mantendo `status` em português | Durável, sem `.bak` (um backup antigo nunca substitui os registros); cópia `Recovery\quarantine.json.pre-v2-<hash>` antes da primeira gravação no formato 2 |
| `scans\index.json` + `scans\<id>.json.gz` | **F5** | Relatório: gzip → temporário + `fsync` → rename → lido de volta e comparado; só depois entra no índice (durável). `scans\removed.json` registra o que foi limpo ou descartado pela retenção |
| `scan-snapshots.json` | 1.14.1 (legado) | Só lido pela 1.15 (importação única por id e SHA-256), exceto em **Limpar histórico**, que o esvazia como a 1.14.1 |
| `audit-log.jsonl` | **F3** | Rotação: 5 MB por arquivo, até 5 arquivos incluindo o ativo |
| `Recovery\` e `scans\Recovery\` | F3/F5 | Arquivos que não puderam ser comprovados; nunca apagados automaticamente |

Temporários órfãos (`*.tmp`) só são removidos quando o destino existe, é válido e é mais novo; caso contrário são preservados ou promovidos com verificação de estrutura (F3).

## 3. Códigos e erros (F4)

- Estados da quarentena, riscos, tipos e erros usam códigos que não dependem do idioma (`src/shared/codes.js`). O texto em português só aparece na gravação do campo legado `status` e na tela, traduzido.
- Erros do IPC chegam ao renderer como `{ code, params }` e são localizados no idioma da interface (`app-error.js`).
- **Reconciliação com a 1.14.1:** se o `status` mudou fora da 1.15, a mudança só é aceita quando é uma transição que a 1.14.1 faz legitimamente **e** o disco confirma. Caso contrário o registro fica em `conflict` (Requer revisão): preservado, com restaurar e excluir bloqueados.

## 4. Medição (F6)

- Relatórios com `measurementVersion: 2`: tamanho lógico (`mappedBytes`, como antes), bytes únicos e bytes contados mais de uma vez por hard links (NTFS, identificados por volume e número do arquivo com precisão total).
- **1.16.0:** com o motor nativo, também os bytes alocados no volume (`allocatedBytes`) e o motor usado (`measurement.engine`). A versão da medição continua 2.
- Relatórios antigos continuam com a medição v1; a comparação entre scans avisa quando os métodos diferem.

## 5. Renderer (F2, F7, F8)

- **Bundle (F2):** esbuild gera um IIFE sem minificação a partir de `bundle-entry.js`; o build recusa construções que a CSP proíbe. O pacote leva o bundle, não os fontes do renderer.
- **Tradução (F7):** textos da interface por chaves (`i18n/pt-BR.json`, `i18n/en-US.json`) ou pelo dicionário legado; dados do usuário marcados com `translate="no"` nunca são traduzidos.
- **Shell persistente e lit-html (F8):**
  - o shell do app é montado uma vez por tela, com regiões (cabeçalho, barra lateral, conteúdo, prévia, diálogo, aviso) regravadas só quando o HTML delas muda;
  - **Configurações, Histórico e Atualização** são renderizadas com lit-html (`src/renderer/tabs/`), numa raiz `div.tab-root[data-i18n-managed]` que o tradutor legado pula. Um render sem mudanças não toca o DOM;
  - as outras 7 abas continuam com templates em string;
  - o estado é um objeto único em `renderer.js`; os eventos continuam delegados no `document`.

## 6. Caminhos de migração

| De | Para | O que acontece |
|---|---|---|
| 1.10.0 a 1.14.1 | 1.15.0 | Configurações e histórico lidos como estão. Relatórios de `scan-snapshots.json` copiados para `scans\` (o arquivo antigo fica intacto). `quarantine.json` copiado para `Recovery\` e regravado no formato 2 na primeira alteração. |
| 1.15.0 | 1.14.1 | A 1.14.1 lê configurações, histórico e quarentena (formato 2 é um array compatível). Relatórios criados pela 1.15 aparecem como "Snapshot ausente", sem perda. |
| 1.14.1 (de volta) | 1.15.0 | Relatórios novos da 1.14.1 são importados uma vez; mudanças na quarentena são conferidas no disco; o que foi limpo não volta (`removed.json`). |

O ciclo 1.14.1 → 1.15.0 → 1.14.1 → 1.15.0 é testado com o código real da tag (testes da F4 e F5 e `bench/compat-cycle.js` com os dois apps Electron).
