# Motor nativo (1.16.0)

`disksnoop-engine.exe` lista pastas e lê metadados. É um executável à parte, em Rust, **somente leitura**, sem dependências externas (só a `std` e funções do Windows declaradas em `engine/src/win.rs`). Não conhece regras de limpeza: totais, classificação, proteções, hash de duplicados e quarentena continuam em JavaScript, num lugar só.

## 1. Quem faz o quê

| Parte | Código | Papel |
|---|---|---|
| Contrato | `src/scanner/engines/contract.js` | O que um motor responde: entradas de uma pasta e metadados de uma entrada |
| Motor de compatibilidade | `src/scanner/engines/node-engine.js` | `fs.readdir` e `fs.lstat` |
| Motor nativo | `src/scanner/engines/native-engine.js` + `engine/` | Lê o que o executável envia |
| Origem e integridade | `src/scanner/engines/engine-binary.js` | Confere o executável antes de cada início |
| Agregação e classificação | `src/scanner/scanner.js`, `hardlinks.js`, `cleanup-context.js` | Fonte única, igual para os dois motores |
| Escolha do motor | `src/main/scan-engine.js` | Automático, Nativo ou Compatibilidade |

## 2. Como o executável lê o disco

- Abre cada pasta só com acesso de listagem (`NtOpenFile`), com caminho NT: caminhos longos, nomes Unicode e nomes terminados em ponto ou espaço funcionam.
- Lista com `GetFileInformationByHandleEx` e consulta cada entrada com `NtQueryInformationByName`, sem abrir o arquivo. A consulta é necessária porque a listagem não traz o número de links, que faz parte das proteções, e pode estar desatualizada.
- Até 4 pastas são lidas em paralelo, e a saída segue a ordem de um percurso em profundidade, a mesma do motor Node. Por isso os relatórios são iguais.
- **Links, junctions e pontos de montagem** nunca são seguidos. Um volume montado numa pasta é registrado como não lido (`MOUNTED_VOLUME`).
- **Nuvem:** placeholders são reconhecidos pela tag e pelos atributos. Nenhum conteúdo é lido, e uma pasta cuja listagem não está no disco não é aberta (aparece como não lida, `CLOUD_ONLY`).
- **Limites:** 16 MB de pastas prontas no executável e 1 MB na fila do scanner. Se o scanner pausa, o pipe enche e o executável para de ler. A listagem de uma única pasta é mantida inteira, como no motor Node.
- Modo `--volumes`: imprime os discos fixos. Substitui a consulta PowerShell, que continua como alternativa.

## 3. Protocolo (versão 1)

Pedido pelo `stdin`: `DSEQ`, versão (u32), tamanho (u32) e corpo: threads (u32), quantidade de textos (u32) e, para cada texto, o número de unidades (u32) e o UTF-16LE. O primeiro texto é a pasta raiz; os demais são pastas ignoradas. Qualquer byte depois do pedido, ou o fim do `stdin`, cancela.

Resposta pelo `stdout`, em quadros: tamanho (u32), tipo (u32) e conteúdo, tudo em little-endian.

| Tipo | Quadro | Conteúdo |
|---:|---|---|
| 1 | Saudação | versão do protocolo (u32) e do motor (UTF-8) |
| 2 | Pasta | profundidade, erro do Windows, número de entradas, unidades do próprio nome, unidades de todos os nomes, reservado (6 × u32); entradas de 80 bytes; nomes em UTF-16LE |
| 3 | Sinal de vida | pastas enviadas (u64), a cada segundo de espera pelo disco |
| 4 | Fim | pastas (u64), CPU em ms (f64), pico de memória em bytes (f64) |
| 5 | Pedido recusado | mensagem (UTF-8) |

Entrada: tamanho, alocado, id, modificação, mudança e criação (6 × f64; datas em ms, com a aritmética do `lstat` do Node), id exato (u64), tipo, atributos da listagem, links, erro, tag e unidades do nome (6 × u32).

Uma mudança incompatível muda a versão. O executável e o leitor vão sempre no mesmo pacote.

## 4. Falhas

Qualquer falha do motor (não inicia, termina antes do fim, quadro inválido, 30 s sem nenhum sinal) descarta **tudo** o que ele entregou, e o scan recomeça do zero com o motor Node. O relatório registra o motor usado e o motivo (`measurement.engine`). Em **Automático**, depois de uma falha o nativo não é mais tentado até o app ser reaberto, e o log de auditoria registra `scan-engine-fallback`.

Se o app ou o scanner some, o `stdin` do executável fecha e ele termina.

## 5. Segurança do executável

- **Origem e integridade:** o SHA-256 e o tamanho são gravados dentro do `app.asar` no build (`engine-manifest.json`). Antes de cada início, o arquivo precisa estar na pasta do app, ser um arquivo comum e ter esse hash. Se não, não é iniciado, e o scan usa o motor Node.
- **O que isso não cobre:** não há assinatura Authenticode (ver [`ASSINATURA-DIGITAL.md`](ASSINATURA-DIGITAL.md)). Quem consegue alterar os arquivos do app pode alterar o `app.asar` junto. Há também um intervalo curto entre a conferência e o início.
- Sem privilégios de administrador, sem rede e com ambiente mínimo. `tests/engine.test.js` confere que o executável não contém nomes de funções de gravação, exclusão, movimentação, rede, registro ou criação de processos.

## 6. Medições

- **Lógico** (`logicalBytes`): soma de todos os caminhos, como sempre.
- **Único** (`uniqueBytes`): cada arquivo uma vez, por identidade (1.15.0).
- **Alocado** (`allocatedBytes`): o que os arquivos ocupam no volume, cada um uma vez, conforme o Windows informa: clusters inteiros, arquivos esparsos e compactação NTFS; um arquivo só na nuvem ocupa zero. Só o motor nativo mede. Não inclui pastas, fluxos alternativos (ADS) nem a MFT. A compactação do Windows para executáveis (CompactOS) também é considerada: num arquivo de teste de 8.000.000 bytes, o motor e o `compact.exe` informaram os mesmos 524.288 bytes.

`measurementVersion` continua 2: os bytes lógicos e únicos têm a mesma definição, e a comparação com relatórios da 1.15.0 continua válida.

### Diferenças intencionais entre os motores

| Caso | Node | Nativo |
|---|---|---|
| Arquivo de nuvem fora das pastas sincronizadas conhecidas | Não é reconhecido um a um | Protegido e sem hash |
| Pasta com a listagem só na nuvem | É aberta | Não é aberta; aparece como não lida |
| Volume montado dentro de uma pasta | Percorrido como pasta comum | Não é lido; aparece como não lido (`MOUNTED_VOLUME`) |
| Entrada listada que não pode ser consultada | Conforme o `lstat` | Contada pela listagem e protegida (número de links desconhecido) |

### O que o relatório informa quando não cobre tudo

- Tudo o que não foi lido entra no total **Sem acesso** e na lista **Itens sem acesso** da Visão Geral (até 500 caminhos), com o motivo: o erro do Windows, `CLOUD_ONLY` ou `MOUNTED_VOLUME`. Na tela, os dois últimos aparecem por extenso.
- A rechecagem como administrador ignora `CLOUD_ONLY` e `MOUNTED_VOLUME`: ela baixaria conteúdo da nuvem ou somaria outro volume ao disco.
- Se a própria pasta escolhida no escopo for um volume montado, o scan é feito pelo motor Node (`ENGINE_MOUNTED_ROOT`), que a lê.
- Links, junctions e pastas ignoradas nas Configurações não são listados: os primeiros apontam para um conteúdo que tem caminho próprio, e as últimas foram escolha do usuário.
- A distinção entre junction e volume montado é testada com um ponto de montagem para um volume inexistente. Um volume real montado numa pasta ainda não foi testado.

## 7. Compilar

Requer Rust (`x86_64-pc-windows-msvc`) e as ferramentas de build do Visual Studio.

```powershell
npm run build:engine
```

Gera `engine/bin/disksnoop-engine.exe` e `engine-manifest.json`, com o Cargo compilando em `tmp/cargo-target`. `npm run dist` já faz isso. Sem o motor compilado, o app funciona com o motor Node.
