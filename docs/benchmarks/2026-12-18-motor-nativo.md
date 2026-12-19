# Motor nativo × Node (1.16.0) — 18/12/2026

Mesmo scanner, mesma agregação e mesma classificação; só muda quem lista as pastas. Execuções alternadas, 1 de aquecimento e 5 medidas, medianas, cache quente. CPU e memória somam o scanner e o executável. Comando: `node bench/engine-compare.js`.

## 1. Scan completo

| Alvo | Motor | Tempo | Entradas/s | CPU | Pico: scanner + executável |
|---|---|---:|---:|---:|---:|
| Corpus (27.767 arquivos, 1.510 pastas) | Node | 3.392 ms | 8.631 | 3.453 ms | 137 MB |
| | Nativo | **2.004 ms (1,7×)** | 14.612 | 2.655 ms (−23%) | 160 + 6 MB |
| Pasta de desenvolvimento (44.601 arquivos, 7.487 pastas) | Node | 4.407 ms | 11.819 | 4.421 ms | 52 MB |
| | Nativo | **583 ms (7,6×)** | 89.375 | 2.358 ms (−47%) | 54 + 6 MB |
| `C:\Windows` (139.546 arquivos, 53.744 pastas) | Node | 34.121 ms | 5.665 | 33.358 ms | 126 MB |
| | Nativo | **7.374 ms (4,6×)** | 26.214 | 29.359 ms (−12%) | 140 + 35 MB |

- **Precisão:** os relatórios foram iguais nos três alvos (totais, hard links, candidatos, proteções, identidades, pastas e duplicados). Só ficam de fora da comparação os ids aleatórios, as datas do scan e o que só o nativo mede.
- **Memória é o ponto pior do nativo:** de 8 a 49 MB a mais, somando os dois processos.
- No corpus o ganho é menor porque boa parte do tempo é o hash dos duplicados, igual nos dois motores. Sem hash, o scan do corpus leva cerca de 0,4 s no nativo.
- Cache frio não foi medido de forma controlada: exigiria limpar o cache do Windows.

## 2. Onde está o custo

- Em `C:\Windows`, com uma thread: abrir pastas 3,0 s, listar 2,6 s e consultar arquivos 11,0 s. São 57 µs por consulta, contra 6 µs em `D:`. É custo do Windows, que o Node também paga.
- **Threads** (`C:\Windows`, sem hash, melhor de 2): 1 → 19,3 s; 2 → 10,5 s; 4 → 6,1 s (CPU 25,7 s); 8 → 4,8 s (CPU 30,7 s). Adotadas 4: com 8, o uso de CPU passa do motor Node.
- Comunicação, agregação e classificação: de 2,6 a 2,8 s de CPU do scanner em `C:\Windows` e 0,3 s no corpus (sem hash).

## 3. Cancelamento (`bench/engine-cancel.js`, 5 vezes, `C:\Windows`)

| | Resposta | Processos encerrados | Executáveis restantes |
|---|---:|---:|---:|
| Node | 0,3 ms | 31 ms | — |
| Nativo | 8 ms | 43 ms | 0 |

## 4. No aplicativo (`bench/app-bench.js`, contra a medição da 1.15.0 na F9)

| | 1.15.0 | 1.16 |
|---|---:|---:|
| Abertura até a tela inicial (mediana de 5) | 3.027 ms | **610 ms** |
| Abertura com relatório (mediana de 5) | 3.107 ms | **718 ms** |
| Scan do corpus, do clique ao relatório (1 execução) | 6.938 ms | 3.050 ms |
| — parte do scanner | 1.928 ms | 204 ms |
| CPU dos processos Electron no scan, total | 3.884 ms | 1.198 ms |
| — renderer / GPU | 1.596 / 2.115 ms | 297 / 779 ms |
| CPU dos processos Electron durante o scan | 6,8% | 4,3% |

- As colunas são de dias diferentes, na mesma máquina. O p90 da abertura da 1.16 foi 2.233 ms, por causa da primeira abertura da série.
- O scan no app é uma única execução por versão. A CPU total cai em parte porque o scan dura menos; a porcentagem compara o uso por segundo.
- Do clique ao relatório, cerca de 2,8 s dos 3,1 s são a espera pela detecção de apps instalados (cerca de 1,6 s) e de pastas sincronizadas (cerca de 0,4 s), que as proteções exigem.
- **Discos:** a consulta PowerShell levou de 1,8 a 4,2 s; `--volumes`, 0,08 s.

## 5. Decisão

**Adotado** como padrão em discos NTFS (Automático), com o Node como alternativa. Mais rápido e com menos CPU nos três alvos, com resultados iguais. O custo é memória.
