# Benchmarks exploratórios — 13/12/2026

> **Natureza deste documento:** medições exploratórias feitas durante o planejamento, numa única máquina, antes de qualquer alteração no scanner. Elas orientam decisões, mas **não substituem** a linha de base formal prevista para a 1.15.0 (corpus reproduzível, cache frio, 5 execuções, mediana e p90).
> Tudo o que aparece como **hipótese** ou **estimativa** não foi comprovado.

## Ambiente

| Item | Valor |
|---|---|
| Sistema | Windows 11 Pro 10.0.26300 |
| Node (scripts) | v24.21.0 |
| Electron do projeto | 43.1.1 (não usado nestes scripts) |
| PowerShell | Windows PowerShell 5.1 (.NET Framework) |
| Disco | Volume C: do usuário (modelo de disco não registrado) |
| Estado do cache | **Quente** (cada árvore foi percorrida antes da medição) |

Os scripts ficaram fora do repositório, no scratchpad da sessão (`bench/walk.js`, `bench/native.ps1`, `bench/i18n.js`, `bench/probe.js`). Todos fazem somente leitura de metadados. Nenhum conteúdo de arquivo foi lido e nada foi gravado no disco analisado. Para reproduzir, eles devem ser incorporados a `bench/` na 1.15.0.

## 1. Tempo real de scans do DiskSnoop 1.14.0

**Método:** leitura dos três snapshots salvos em `%APPDATA%\DiskSnoop\scan-snapshots.json`, usando `startedAt` e `finishedAt` de cada resultado. Os caminhos não foram exibidos.

| Scan | Arquivos | Pastas | Duração | Tamanho do snapshot |
|---|---:|---:|---:|---:|
| C: (1) | 363.027 | 76.999 | 88,6 s | 150 KB |
| C: (2) | 362.927 | 76.995 | 109,1 s | 218 KB |
| C: (3) | 462.305 | 90.844 | 156,9 s | 92 KB |

**Resultado comprovado:** de 3,5 a 5 mil entradas por segundo em scans reais completos. Os snapshots têm de 90 a 220 KB.
**Limitação:** não se sabe o estado do cache nem a carga da máquina nesses scans.

## 2. Varredura sequencial × paralela × API nativa

**Método:**
- `walk.js seq`: reproduz o padrão do scanner atual (`readdir` seguido de `await lstat` sequencial por entrada).
- `walk.js par N`: concorrência limitada a N operações, num **desenho ingênuo** (`Promise.all` sobre todas as entradas de cada pasta).
- `walk.js dirents`: só `readdir` com tipos, sem `lstat`. Serve como limite inferior para o Node.
- `native.ps1`: C# compilado via `Add-Type`, com `FindFirstFileExW`, `FindExInfoBasic` e `FIND_FIRST_EX_LARGE_FETCH`, em um único thread. É um **substituto** de um helper nativo, não o helper em Rust.

### C:\Windows (160.090 arquivos e 53.537 pastas)

| Modo | Tempo | Entradas/s | CPU | Pico de RSS |
|---|---:|---:|---:|---:|
| Node sequencial | 46,3 s | 4.616 | 45,5 s | 114 MB |
| Node paralelo (32) — 1ª | 36,2 s | 5.902 | 71,0 s | 410 MB |
| Node paralelo (32) — 2ª | 26,6 s | 8.036 | 67,0 s | 431 MB |
| Node paralelo (64, threadpool 16) | 24,4 s | 8.765 | 64,6 s | 436 MB |
| Node só readdir (sem tamanhos) | 13,2 s | 16.144 | 11,1 s | 79 MB |
| Nativo `FindFirstFileExW` — 1ª | 7,5 s | 28.302 | 7,1 s | não medido |
| Nativo `FindFirstFileExW` — 2ª | 8,8 s | 24.414 | 7,9 s | não medido |

Todos os modos que leem tamanho encontraram exatamente **160.090 arquivos e 34.906.007.392 bytes**. Isso serve de checagem cruzada de precisão.

### C:\Program Files (4.158 arquivos e 642 pastas)

Node sequencial levou 711–1.300 ms. Node paralelo (32) levou 153–155 ms, de 4,6× a 8,5× mais rápido.

### Conclusões, com o grau de certeza de cada uma

- **Comprovado:** a API nativa, em um único thread, foi de **5,3× a 6,1×** mais rápida que o Node sequencial, com cerca de **6× menos CPU**, em `C:\Windows`.
- **Comprovado:** a paralelização ingênua em Node rendeu só **1,3× a 1,9×** numa árvore grande, **quase quadruplicou a memória** e aumentou a CPU total.
- **Comprovado:** listar e ler atributos domina o custo. A velocidade da varredura pura é próxima à dos scans reais completos.
- **Hipótese:** uma fila de diretórios bem desenhada em Node chega a cerca de 1,5–2× sem aumentar a memória.
- **Hipótese:** um helper em Rust é no mínimo tão rápido quanto o substituto em C#.
- **Desconhecido:** custo de obter FileId e tamanho alocado (`FileIdBothDirectoryInfo`), comportamento com **cache frio**, e custo da comunicação entre o helper e o JS de ponta a ponta.

## 3. Hard links

**Método:** `walk.js` agrupando por `dev:ino` os arquivos com `nlink > 1`.

**Resultado comprovado (C:\Windows):** 83.852 arquivos têm vários hard links. O total lógico contado é 34,9 GB, mas os bytes únicos são 25,1 GB. A **contagem a mais é de 9,8 GB (39%)**. O scanner atual soma `stat.size` para cada link.

## 4. Pastas sincronizadas com a nuvem (OneDrive)

**Método:** leitura de `HKCU\Software\Microsoft\OneDrive\Accounts\*\UserFolder` e `HKLM\...\Explorer\SyncRootManager\*\UserSyncRoots`. Varredura de metadados com o substituto nativo (atributo `RECALL_ON_DATA_ACCESS`/`OFFLINE` e tag de reparse `CLOUD`) e com o Node. Sonda `lstat`, `readlink` e `realpath` nos placeholders.

**Resultados comprovados:**
- Existem 2 pastas OneDrive registradas, e as duas aparecem tanto em `SyncRootManager` quanto em `Accounts`.
- Em uma conta, **47 de 363 arquivos (13,6 MB de 54,8 MB) estão só na nuvem**, e o Node os conta como ocupados.
- Para o Node, **um placeholder de nuvem é indistinguível de uma pasta ou arquivo comum**: `lstat` não marca link, `nlink` é 1, `readlink` devolve `EINVAL` e `realpath` não muda. Sem API nativa, a única detecção possível em Node é contextual (registro, nomes e marcadores).

**Não testado de propósito:** ler o conteúdo de um placeholder, porque dispararia o download (hidratação). Mover um item para fora da raiz sincronizada também não foi testado, porque o OneDrive interpreta isso como exclusão na nuvem. Os dois comportamentos são documentados pela Microsoft, mas não foram reproduzidos aqui.

## 5. Custo da tradução renderizada (i18n)

**Método:** `i18n.js` carrega `src/renderer/i18n.js` numa VM do Node e chama `translateRenderedText("en-US", texto)`. São 1.000 textos ausentes do dicionário (caminhos) e 489 textos presentes, em 3 execuções.

| Conjunto | Tempo |
|---|---:|
| 1.000 textos ausentes do dicionário | 74–103 ms |
| 489 textos presentes no dicionário | 0,4–0,7 ms |

**Comprovado:** o custo vem de criar um `new RegExp` para cada um dos 111 padrões a cada texto. Também está comprovado que dados do usuário são traduzidos indevidamente: "Quarentena" vira "Quarantine", "Histórico" vira "History".
**Limitação:** a medição foi feita em Node, fora do renderer do Electron, então o tempo real por renderização não foi medido.

## O que ainda falta medir (linha de base da 1.15.0)

1. Corpus sintético reproduzível (hard links, caminhos > 260 caracteres, Unicode, aninhamento profundo).
2. Cache frio, via VHDX desanexado e anexado de novo.
3. Memória e CPU de cada processo do app (`app.getAppMetrics()`) em repouso, durante e depois do scan.
4. Tempo de renderização por aba, nos dois idiomas.
5. Scanner real do DiskSnoop, não só o script de varredura.
